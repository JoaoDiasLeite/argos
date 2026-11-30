import { describe, it, expect, vi } from 'vitest'
import {
  SPEECH_TEXT_MAX,
  cleanSpeechEnded,
  createSpeechController,
  isVoicePhase,
  micAllowedFor,
  speechEngineFor,
  speechText,
  speechWatchdogMs,
  voicePresence,
  type AssistantSpeakMessage,
  type MicSurface,
  type PcmChunk,
  type SpeechEngine,
  type SpeechTarget
} from './assistant-speech-pure'
import { ASSISTANT_PRESENCE_IDLE } from './assistant-presence-pure'
import type { AssistantVoiceEngine } from './assistant-prefs-pure'

describe('micAllowedFor', () => {
  const surfaces: MicSurface[] = ['bubble', 'assistant-main', 'assistant-summon', 'other']
  const bools = [false, true]

  it('follows the matrix: the bubble on dictation, the two Argos windows on the gate and voice in, nothing else', () => {
    for (const surface of surfaces)
      for (const companionVoice of bools)
        for (const assistantGate of bools)
          for (const voiceIn of bools) {
            const want =
              surface === 'bubble' ? companionVoice : surface === 'other' ? false : assistantGate && voiceIn
            expect(micAllowedFor(surface, { companionVoice, assistantGate, voiceIn }), `${surface} ${companionVoice} ${assistantGate} ${voiceIn}`).toBe(want)
          }
  })

  it('never lets the orb or any other window in', () => {
    expect(micAllowedFor('other', { companionVoice: true, assistantGate: true, voiceIn: true })).toBe(false)
  })
})

describe('isVoicePhase', () => {
  it('takes the three phases only', () => {
    for (const p of ['idle', 'recording', 'transcribing']) expect(isVoicePhase(p)).toBe(true)
    for (const p of ['speak', '', null, 1, {}]) expect(isVoicePhase(p)).toBe(false)
  })
})

describe('voicePresence', () => {
  const base = { ...ASSISTANT_PRESENCE_IDLE, unseen: 3, needsYou: true }

  it('keeps the base when no voice is going', () => {
    expect(voicePresence(base, { phase: 'idle', speaking: false })).toBe(base)
  })

  it('lays listen, think and speak over the state only', () => {
    expect(voicePresence(base, { phase: 'recording', speaking: false })).toEqual({ ...base, state: 'listen' })
    expect(voicePresence(base, { phase: 'transcribing', speaking: false })).toEqual({ ...base, state: 'think' })
    expect(voicePresence(base, { phase: 'idle', speaking: true })).toEqual({ ...base, state: 'speak' })
  })

  it('lets the user talking win over Argos speaking', () => {
    expect(voicePresence(base, { phase: 'recording', speaking: true }).state).toBe('listen')
  })
})

describe('speechText', () => {
  it('strips markdown marks and keeps the words', () => {
    expect(speechText('## Today\n\n- **two** runs ended\n- one `opsterm` _waits_')).toBe('Today. two runs ended. one opsterm waits.')
  })

  it('drops links’ targets, bare URLs and code blocks', () => {
    expect(speechText('See [the notes](https://x.test/a) or https://y.test/b now.')).toBe('See the notes or now.')
    expect(speechText('Run this:\n```sh\nrm -rf /\n```\nDone.')).toBe('Run this: Done.')
    expect(speechText('![img](a.png) www.example.com ok')).toBe('ok.')
  })

  it('is empty when nothing sayable is left', () => {
    expect(speechText('```\ncode\n```')).toBe('')
    expect(speechText('   ')).toBe('')
    expect(speechText(undefined as unknown as string)).toBe('')
  })

  it('caps at the limit, at a sentence end when there is one', () => {
    const sentence = 'This is one sentence of the answer. '
    const out = speechText(sentence.repeat(40))
    expect(out.length).toBeLessThanOrEqual(SPEECH_TEXT_MAX)
    expect(out.endsWith('answer.')).toBe(true)
  })

  it('caps at a word with an ellipsis when there is no sentence end', () => {
    const out = speechText('word '.repeat(300))
    expect(out.length).toBeLessThanOrEqual(SPEECH_TEXT_MAX)
    expect(out.endsWith('word…')).toBe(true)
    const solid = speechText('x'.repeat(2000))
    expect(solid.length).toBe(SPEECH_TEXT_MAX)
    expect(solid.endsWith('…')).toBe(true)
  })
})

describe('cleanSpeechEnded', () => {
  it('takes an id and a known reason, done by default', () => {
    expect(cleanSpeechEnded({ id: 's1', reason: 'no-voice' })).toEqual({ id: 's1', reason: 'no-voice' })
    expect(cleanSpeechEnded({ id: 's1', reason: 'whatever' })).toEqual({ id: 's1', reason: 'done' })
    expect(cleanSpeechEnded({ id: 's1' })).toEqual({ id: 's1', reason: 'done' })
  })

  it('refuses what has no usable id', () => {
    for (const raw of [null, 's1', [], {}, { id: '' }, { id: 5 }, { id: 'x'.repeat(65) }]) expect(cleanSpeechEnded(raw)).toBeNull()
  })
})

describe('speechEngineFor', () => {
  it('gives the registered engine and never falls back to another', () => {
    const os: SpeechEngine = { id: 'os', available: async () => true, synthesize: async () => 'renderer' }
    const engines = new Map<AssistantVoiceEngine, SpeechEngine>([['os', os]])
    expect(speechEngineFor('os', engines)).toBe(os)
    expect(speechEngineFor('local', engines)).toBeNull()
  })
})

describe('speechWatchdogMs', () => {
  it('stays between 10 s and 2 min', () => {
    expect(speechWatchdogMs('')).toBe(10_000)
    expect(speechWatchdogMs('x'.repeat(600))).toBe(53_000)
    expect(speechWatchdogMs('x'.repeat(5000))).toBe(120_000)
  })
})

// ─── The controller ──────────────────────────────────────────────────────────

const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

function fakeTarget(): SpeechTarget & { sent: { channel: string; msg: unknown }[]; gone: boolean } {
  const t = {
    sent: [] as { channel: string; msg: unknown }[],
    gone: false,
    alive: () => !t.gone,
    send: (channel: string, msg: unknown) => {
      t.sent.push({ channel, msg })
    }
  }
  return t as SpeechTarget & typeof t
}

function setup(opts: { voiceOut?: boolean; engine?: AssistantVoiceEngine } = {}) {
  const state = { voiceOut: opts.voiceOut ?? true, engine: opts.engine ?? ('os' as AssistantVoiceEngine) }
  const speaking: boolean[] = []
  const timers: { fn: () => void; ms: number; cleared: boolean }[] = []
  let n = 0
  const c = createSpeechController({
    voiceOutOn: () => state.voiceOut,
    engine: () => state.engine,
    newId: () => `s${++n}`,
    onSpeaking: (on) => speaking.push(on),
    setTimer: (fn, ms) => {
      const t = { fn, ms, cleared: false }
      timers.push(t)
      return t
    },
    clearTimer: (t) => {
      ;(t as { cleared: boolean }).cleared = true
    }
  })
  return { c, state, speaking, timers }
}

const osEngine = (): SpeechEngine => ({ id: 'os', available: async () => true, synthesize: async () => 'renderer' })

describe('createSpeechController', () => {
  it('speaks nothing with the pref off', async () => {
    const { c, speaking } = setup({ voiceOut: false })
    const synth = vi.fn(async () => 'renderer' as const)
    c.register({ id: 'os', available: async () => true, synthesize: synth })
    const target = fakeTarget()
    expect(await c.speak('Hello.', 'en', target)).toEqual({ ok: false, reason: 'off' })
    expect(synth).not.toHaveBeenCalled()
    expect(target.sent).toEqual([])
    expect(speaking).toEqual([])
  })

  it('hands the os engine’s text to the window and ends on its answer', async () => {
    const { c, speaking, timers } = setup()
    c.register(osEngine())
    const target = fakeTarget()
    const p = c.speak('**Two** runs ended.', 'pt-PT', target)
    await flush()
    expect(target.sent).toEqual([{ channel: 'assistant:speak', msg: { id: 's1', lang: 'pt-PT', kind: 'os', text: 'Two runs ended.' } }])
    expect(speaking).toEqual([true])
    expect(c.current()?.id).toBe('s1')
    expect(c.speaking()).toBe(true)
    c.ended(target, { id: 's1', reason: 'done' })
    expect(await p).toEqual({ ok: true })
    expect(speaking).toEqual([true, false])
    expect(timers[0].cleared).toBe(true)
    // The window ended it itself: no stop goes back.
    expect(target.sent).toHaveLength(1)
    expect(c.current()).toBeNull()
  })

  it('reports no-voice when the window has no voice for the language', async () => {
    const { c } = setup()
    c.register(osEngine())
    const target = fakeTarget()
    const p = c.speak('Olá.', 'pt-PT', target)
    await flush()
    c.ended(target, { id: 's1', reason: 'no-voice' })
    expect(await p).toEqual({ ok: false, reason: 'no-voice' })
  })

  it('ignores an end from another window or for another id', async () => {
    const { c } = setup()
    c.register(osEngine())
    const target = fakeTarget()
    void c.speak('Hello.', 'en', target)
    await flush()
    c.ended(fakeTarget(), { id: 's1' })
    c.ended(target, { id: 's9' })
    expect(c.current()?.id).toBe('s1')
  })

  it('speaks nothing on an engine that is not registered (local, not built)', async () => {
    const { c, speaking } = setup({ engine: 'local' })
    c.register(osEngine())
    const target = fakeTarget()
    expect(await c.speak('Hello.', 'en', target)).toEqual({ ok: false, reason: 'no-voice' })
    expect(target.sent).toEqual([])
    expect(speaking).toEqual([])
  })

  it('says nothing for an answer with nothing sayable', async () => {
    const { c } = setup()
    c.register(osEngine())
    const target = fakeTarget()
    expect(await c.speak('```\nx\n```', 'en', target)).toEqual({ ok: false, reason: 'stopped' })
    expect(target.sent).toEqual([])
  })

  it('a stop cancels a synth still pending: its signal aborts and nothing is sent', async () => {
    const { c, speaking } = setup()
    let signal: AbortSignal | null = null
    let release!: () => void
    c.register({
      id: 'os',
      available: async () => true,
      synthesize: (_t, _l, s) => {
        signal = s
        return new Promise((r) => (release = () => r('renderer')))
      }
    })
    const target = fakeTarget()
    const p = c.speak('Hello.', 'en', target)
    await flush()
    expect(signal).not.toBeNull()
    // Synthesizing is not speaking yet: the presence does not show it.
    expect(c.current()?.id).toBe('s1')
    expect(c.speaking()).toBe(false)
    c.stop('barge-in')
    expect(signal!.aborted).toBe(true)
    expect(await p).toEqual({ ok: false, reason: 'stopped' })
    release()
    await flush()
    expect(target.sent).toEqual([])
    expect(speaking).toEqual([])
  })

  it('a stop while speaking tells the window to stop', async () => {
    const { c, speaking } = setup()
    c.register(osEngine())
    const target = fakeTarget()
    const p = c.speak('Hello.', 'en', target)
    await flush()
    c.stop('user')
    expect(await p).toEqual({ ok: false, reason: 'stopped' })
    expect(target.sent[1]).toEqual({ channel: 'assistant:speech-stop', msg: { id: 's1' } })
    expect(speaking).toEqual([true, false])
  })

  it('the pref going off ends it as off', async () => {
    const { c, state } = setup()
    c.register(osEngine())
    const target = fakeTarget()
    const p = c.speak('Hello.', 'en', target)
    await flush()
    state.voiceOut = false
    c.stop('off')
    expect(await p).toEqual({ ok: false, reason: 'off' })
  })

  it('a new utterance stops the one going on', async () => {
    const { c } = setup()
    c.register(osEngine())
    const target = fakeTarget()
    const first = c.speak('One.', 'en', target)
    await flush()
    const second = c.speak('Two.', 'en', target)
    expect(await first).toEqual({ ok: false, reason: 'stopped' })
    await flush()
    expect(c.current()?.id).toBe('s2')
    c.ended(target, { id: 's2' })
    expect(await second).toEqual({ ok: true })
  })

  it('the watchdog ends a speech the window never answers, and stops the window', async () => {
    const { c, timers, speaking } = setup()
    c.register(osEngine())
    const target = fakeTarget()
    const p = c.speak('Hello.', 'en', target)
    await flush()
    expect(timers).toHaveLength(1)
    timers[0].fn()
    expect(await p).toEqual({ ok: true })
    expect(target.sent[1]).toEqual({ channel: 'assistant:speech-stop', msg: { id: 's1' } })
    expect(speaking).toEqual([true, false])
  })

  it('a window gone before the speech sends nothing', async () => {
    const { c } = setup()
    c.register(osEngine())
    const target = fakeTarget()
    target.gone = true
    expect(await c.speak('Hello.', 'en', target)).toEqual({ ok: false, reason: 'stopped' })
    expect(target.sent).toEqual([])
  })

  it('an engine with no voice for the language sends nothing', async () => {
    const { c } = setup()
    c.register({ id: 'os', available: async () => false, synthesize: async () => 'renderer' })
    const target = fakeTarget()
    expect(await c.speak('Hello.', 'en', target)).toEqual({ ok: false, reason: 'no-voice' })
    expect(target.sent).toEqual([])
  })

  it('a failing engine ends as failed', async () => {
    const { c } = setup()
    c.register({ id: 'os', available: async () => true, synthesize: async () => Promise.reject(new Error('boom')) })
    expect(await c.speak('Hello.', 'en', fakeTarget())).toEqual({ ok: false, reason: 'failed' })
  })

  describe('the PCM path (the seam for a local engine)', () => {
    async function* chunks(list: PcmChunk[], gate?: Promise<void>): AsyncIterable<PcmChunk> {
      for (const [i, c] of list.entries()) {
        if (i === 1 && gate) await gate
        yield c
      }
    }
    const a = { sampleRate: 22050, samples: new Float32Array([0.1, 0.2]) }
    const b = { sampleRate: 22050, samples: new Float32Array([0.3]) }

    it('sends each chunk in order, then a last one', async () => {
      const { c } = setup({ engine: 'local' })
      c.register({ id: 'local', available: async () => true, synthesize: async () => chunks([a, b]) })
      const target = fakeTarget()
      const p = c.speak('One. Two.', 'pt-PT', target)
      await flush()
      const msgs = target.sent.map((s) => s.msg as AssistantSpeakMessage)
      expect(msgs.map((m) => (m.kind === 'pcm' ? [m.seq, m.last, m.samples.length] : null))).toEqual([
        [0, false, 2],
        [1, false, 1],
        [2, true, 0]
      ])
      c.ended(target, { id: 's1' })
      expect(await p).toEqual({ ok: true })
    })

    it('a stop between chunks sends no more of them', async () => {
      const { c } = setup({ engine: 'local' })
      let open!: () => void
      const gate = new Promise<void>((r) => (open = r))
      c.register({ id: 'local', available: async () => true, synthesize: async () => chunks([a, b], gate) })
      const target = fakeTarget()
      const p = c.speak('One. Two.', 'en', target)
      await flush()
      c.stop('barge-in')
      open()
      await flush()
      expect(await p).toEqual({ ok: false, reason: 'stopped' })
      expect(target.sent.map((s) => s.channel)).toEqual(['assistant:speak', 'assistant:speech-stop'])
    })
  })
})

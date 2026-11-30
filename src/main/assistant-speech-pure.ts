// Argos's voice (phase 6), the parts with no electron in them: who may use the microphone,
// what of an answer is spoken, what the orb shows while the user talks or Argos speaks, and
// the one utterance at a time main keeps (assistant-speech.ts wires it to the windows).
//
// Voice in is push-to-talk in a window (the main window or the summon window): Electron's
// globalShortcut has no key-up, so "send on release" cannot be a global key. The window
// records, main transcribes with the companion's local dictation (companion-voice.ts), and
// the text only ever fills the line to ask. No voice path reaches a card (rule 1), and none
// of it starts a model (rule 8): the answer is spoken only after the user asked.
//
// Voice out is a pluggable engine behind speak(text, lang). The baseline, 'os', is the
// system's own voices through Web Speech in the window: main hands the window the text and
// the window speaks it ('renderer'). The seam for a local engine is the PCM path: the engine
// yields chunks of samples, main sends each to the window, which plays them with an
// AudioContext.
//
// The 'local' engine (sherpa-onnx with Piper `pt_PT-tugão-medium` and an English Piper
// voice, downloaded on first use like the dictation model, run in a worker like
// companion-voice-worker.ts, sentence-chunked) is NOT built. It waits on a human listening
// test of the pt-PT voice and on a check of the GPL-3 licence of the espeak-ng data Piper
// phonemizes with. Until it is registered, a 'local' pref speaks nothing ('no-voice').

import type { AssistantVoiceEngine } from './assistant-prefs-pure'
import type { AssistantPresence, AssistantPresenceState } from './assistant-presence-pure'

export type SpeechLang = 'en' | 'pt-PT'

// ─── The microphone ──────────────────────────────────────────────────────────

/** Which renderer asks for the microphone. 'other' is every window that is none of these
 *  (the mini orb, the pet, the overlay, a pop-out). */
export type MicSurface = 'bubble' | 'assistant-main' | 'assistant-summon' | 'other'

export interface MicState {
  /** The companion's dictation switch (config.json companion.voice). */
  companionVoice: boolean
  /** Developer mode and Argos's own switch. */
  assistantGate: boolean
  /** Argos's "talk to Argos" pref. */
  voiceIn: boolean
}

/**
 * Whether this renderer may open the microphone (audio only; the caller refuses video).
 * The companion's bubble, with dictation on; the main window or the summon window, with
 * Argos's gate on and voice in on. Nothing else, ever.
 */
export function micAllowedFor(surface: MicSurface, s: MicState): boolean {
  if (surface === 'bubble') return s.companionVoice
  if (surface === 'assistant-main' || surface === 'assistant-summon') return s.assistantGate && s.voiceIn
  return false
}

/** What the window doing push-to-talk says it is doing (assistant:voice-phase). */
export const ASSISTANT_VOICE_PHASES = ['idle', 'recording', 'transcribing'] as const
export type AssistantVoicePhase = (typeof ASSISTANT_VOICE_PHASES)[number]

export function isVoicePhase(v: unknown): v is AssistantVoicePhase {
  return (ASSISTANT_VOICE_PHASES as readonly unknown[]).includes(v)
}

/** A recording held past this is taken as forgotten (the companion's clip cap is 30 s). */
export const VOICE_PHASE_MAX_MS = 45_000

// ─── Presence while talking ──────────────────────────────────────────────────

/**
 * The presence the summon window and the orb are shown: the main window's own, with what
 * main knows of the voice laid over it. The user talking wins (they barge in on a speech),
 * then the transcription, then Argos speaking.
 */
export function voicePresence(base: AssistantPresence, voice: { phase: AssistantVoicePhase; speaking: boolean }): AssistantPresence {
  const state: AssistantPresenceState | null =
    voice.phase === 'recording' ? 'listen' : voice.phase === 'transcribing' ? 'think' : voice.speaking ? 'speak' : null
  return state && state !== base.state ? { ...base, state } : base
}

// ─── What is spoken ──────────────────────────────────────────────────────────

export const SPEECH_TEXT_MAX = 600

/**
 * An answer as it is read aloud: markdown marks, code, links' targets and bare URLs out,
 * whitespace folded, at most SPEECH_TEXT_MAX characters, cut at the last sentence end (or
 * word) before that. Empty when nothing sayable is left.
 */
export function speechText(text: string): string {
  let s = typeof text === 'string' ? text : ''
  s = s
    // Fenced code is not read out.
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    // Images go; a link keeps its words.
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<(https?:\/\/|mailto:)[^>]*>/gi, ' ')
    .replace(/\b(https?:\/\/|www\.)[^\s)>\]]+/gi, ' ')
    // Inline code keeps its words, without the ticks.
    .replace(/`([^`]*)`/g, '$1')
    // Headings, quotes, list marks and rules at a line start.
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/^\s*([-*+]|\d+[.)])\s+/gm, '')
    .replace(/^\s*([-*_]\s*){3,}$/gm, ' ')
    // Emphasis and strike marks.
    .replace(/(\*\*|__|~~)(.+?)\1/g, '$2')
    .replace(/(^|[^\w*])[*_]([^*_\n]+)[*_](?=[^\w*]|$)/g, '$1$2')
    // Table pipes.
    .replace(/\|/g, ' ')
  // Each line its own sentence, so a list is not read as one run-on.
  s = s
    .split(/\n+/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .map((l) => (/[.!?…:;]$/.test(l) ? l : `${l}.`))
    .join(' ')
  if (s.length <= SPEECH_TEXT_MAX) return s
  const cut = s.slice(0, SPEECH_TEXT_MAX)
  const sentence = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '), cut.lastIndexOf('… '))
  if (sentence >= SPEECH_TEXT_MAX / 2) return cut.slice(0, sentence + 1)
  // One character is kept for the ellipsis.
  const room = cut.slice(0, SPEECH_TEXT_MAX - 1)
  const word = room.lastIndexOf(' ')
  return (word > 0 ? room.slice(0, word) : room).replace(/[\s,;:]+$/, '') + '…'
}

// ─── Engines ─────────────────────────────────────────────────────────────────

/** A piece of a local engine's speech: mono samples in [-1, 1]. */
export interface PcmChunk {
  sampleRate: number
  samples: Float32Array
}

/** 'renderer': the window speaks the text itself (the 'os' engine, Web Speech). Otherwise the
 *  samples, chunk by chunk (a sentence at a time), for the window to play. */
export type SpeechOutput = 'renderer' | AsyncIterable<PcmChunk>

export interface SpeechEngine {
  id: AssistantVoiceEngine
  /** Whether this engine has a voice for the language here (a model on disk, say). The 'os'
   *  engine answers true: only the window knows its system voices, and says 'no-voice'. */
  available(lang: SpeechLang): Promise<boolean>
  /** Stops at once when `signal` aborts (no chunk after it). */
  synthesize(text: string, lang: SpeechLang, signal: AbortSignal): Promise<SpeechOutput>
}

/** The engine the prefs pick, or null while none is registered for it (the 'local' engine is
 *  not built): then nothing is spoken and the answer is 'no-voice'. Never another engine. */
export function speechEngineFor(pref: AssistantVoiceEngine, engines: ReadonlyMap<AssistantVoiceEngine, SpeechEngine>): SpeechEngine | null {
  return engines.get(pref) ?? null
}

// ─── To and from the window ──────────────────────────────────────────────────

/**
 * main → window, `assistant:speak`. 'os': speak `text` in `lang` with a system voice whose
 * lang matches exactly (never pt-BR for pt-PT), then answer `assistant:speech-ended`.
 * 'pcm': one chunk of utterance `id`, in order of `seq` from 0; `last` closes it (its
 * samples may be empty). The window plays them in order, answers `speech-ended` after the
 * last one has played, and drops any chunk whose id is not the utterance it is on (a late
 * chunk after a stop).
 */
export type AssistantSpeakMessage =
  | { id: string; lang: SpeechLang; kind: 'os'; text: string }
  | { id: string; lang: SpeechLang; kind: 'pcm'; seq: number; sampleRate: number; samples: Float32Array; last: boolean }

/** main → window, `assistant:speech-stop`: stop utterance `id` now and say nothing more of it. */
export interface AssistantSpeechStopMessage {
  id: string
}

/** window → main, `assistant:speech-ended`. 'no-voice': no system voice for the language. */
export const SPEECH_END_REASONS = ['done', 'no-voice', 'failed'] as const
export type SpeechEndReason = (typeof SPEECH_END_REASONS)[number]

export function cleanSpeechEnded(raw: unknown): { id: string; reason: SpeechEndReason } | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (typeof r.id !== 'string' || !r.id || r.id.length > 64) return null
  const reason = (SPEECH_END_REASONS as readonly unknown[]).includes(r.reason) ? (r.reason as SpeechEndReason) : 'done'
  return { id: r.id, reason }
}

// ─── One utterance at a time ─────────────────────────────────────────────────

export type SpeakResult = { ok: true } | { ok: false; reason: 'off' | 'no-voice' | 'stopped' | 'failed' }

/** Why a speech stopped: the user's stop, the user talking or typing or clicking, a new
 *  question, or the pref or the gate going off. */
export type StopReason = 'user' | 'barge-in' | 'new-question' | 'off'

/** The window an utterance goes to. */
export interface SpeechTarget {
  /** False once the window is gone: nothing more is sent. */
  alive(): boolean
  send(channel: 'assistant:speak', msg: AssistantSpeakMessage): void
  send(channel: 'assistant:speech-stop', msg: AssistantSpeechStopMessage): void
}

export interface SpeechControllerDeps {
  /** Voice out is on: the gate and the pref, read at every step. */
  voiceOutOn: () => boolean
  engine: () => AssistantVoiceEngine
  newId: () => string
  /** Speaking started (true) or ended (false), for the presence. */
  onSpeaking: (speaking: boolean) => void
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (t: unknown) => void
}

/** How long a speech may go unanswered before main takes it as over (a window that hid, or
 *  one that does not speak yet): about 80 ms a character, 10 s at least, 2 min at most. */
export function speechWatchdogMs(text: string): number {
  return Math.min(120_000, Math.max(10_000, 5_000 + text.length * 80))
}

export interface SpeechController {
  register(engine: SpeechEngine): void
  speak(text: string, lang: SpeechLang, target: SpeechTarget): Promise<SpeakResult>
  stop(reason: StopReason): void
  /** The window's answer; ignored unless it is the current utterance's window and id. */
  ended(target: SpeechTarget, raw: unknown): void
  /** The utterance going on, if any (synthesizing included). */
  current(): { id: string; target: SpeechTarget } | null
  /** Something of the utterance reached its window: what the presence shows as speak, in step
   *  with onSpeaking. False while an engine is still synthesizing. */
  speaking(): boolean
}

export function createSpeechController(deps: SpeechControllerDeps): SpeechController {
  const engines = new Map<AssistantVoiceEngine, SpeechEngine>()
  const setTimer = deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms))
  const clearTimer = deps.clearTimer ?? ((t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>))

  interface Utterance {
    id: string
    target: SpeechTarget
    abort: AbortController
    /** Something was sent to the window: a stop must reach it. */
    sent: boolean
    timer: unknown
    resolve: (r: SpeakResult) => void
  }
  let cur: Utterance | null = null

  /** Ends `u` once. Unless the window itself said it ended, a window that heard something
   *  of it is told to stop (a stop, a barge-in, the pref off, the watchdog). */
  const finish = (u: Utterance, r: SpeakResult, fromWindow = false): void => {
    if (cur !== u) return
    cur = null
    if (u.timer !== null) clearTimer(u.timer)
    u.abort.abort()
    if (u.sent && !fromWindow && u.target.alive()) u.target.send('assistant:speech-stop', { id: u.id })
    if (u.sent) deps.onSpeaking(false)
    u.resolve(r)
  }

  const stop = (reason: StopReason): void => {
    if (cur) finish(cur, { ok: false, reason: reason === 'off' ? 'off' : 'stopped' })
  }

  return {
    register(engine) {
      engines.set(engine.id, engine)
    },

    async speak(text, lang, target) {
      // A new utterance replaces the one going on.
      stop('new-question')
      if (!deps.voiceOutOn()) return { ok: false, reason: 'off' }
      const said = speechText(text)
      if (!said || !target.alive()) return { ok: false, reason: 'stopped' }
      const engine = speechEngineFor(deps.engine(), engines)
      if (!engine) return { ok: false, reason: 'no-voice' }

      let resolve!: (r: SpeakResult) => void
      const done = new Promise<SpeakResult>((r) => (resolve = r))
      const u: Utterance = { id: deps.newId(), target, abort: new AbortController(), sent: false, timer: null, resolve }
      cur = u

      const begin = (): void => {
        if (u.sent) return
        u.sent = true
        deps.onSpeaking(true)
      }
      // Still the one to speak, still wanted, still a window to speak in.
      const live = (): boolean => {
        if (cur !== u) return false
        if (!deps.voiceOutOn()) {
          finish(u, { ok: false, reason: 'off' })
          return false
        }
        if (!target.alive()) {
          finish(u, { ok: false, reason: 'stopped' })
          return false
        }
        return true
      }

      void (async () => {
        try {
          if (!(await engine.available(lang))) return finish(u, { ok: false, reason: 'no-voice' })
          if (!live()) return
          const out = await engine.synthesize(said, lang, u.abort.signal)
          if (!live()) return
          u.timer = setTimer(() => finish(u, { ok: true }), speechWatchdogMs(said))
          if (out === 'renderer') {
            begin()
            target.send('assistant:speak', { id: u.id, lang, kind: 'os', text: said })
            return
          }
          let seq = 0
          let rate = 0
          for await (const chunk of out) {
            if (!live()) return
            begin()
            rate = chunk.sampleRate
            target.send('assistant:speak', { id: u.id, lang, kind: 'pcm', seq: seq++, sampleRate: chunk.sampleRate, samples: chunk.samples, last: false })
          }
          if (!live()) return
          begin()
          target.send('assistant:speak', { id: u.id, lang, kind: 'pcm', seq, sampleRate: rate, samples: new Float32Array(0), last: true })
        } catch {
          if (cur === u) finish(u, { ok: false, reason: u.abort.signal.aborted ? 'stopped' : 'failed' })
        }
      })()
      return done
    },

    stop,

    ended(target, raw) {
      const e = cleanSpeechEnded(raw)
      if (!e || !cur || cur.id !== e.id || cur.target !== target) return
      finish(cur, e.reason === 'done' ? { ok: true } : { ok: false, reason: e.reason }, true)
    },

    current: () => (cur ? { id: cur.id, target: cur.target } : null),

    speaking: () => !!cur?.sent
  }
}

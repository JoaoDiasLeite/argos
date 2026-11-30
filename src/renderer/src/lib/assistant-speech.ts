import { useEffect, useSyncExternalStore } from 'react'
import type { AssistantSpeakMessage, AssistantSpeechEndReason } from '../types'
import { useAssistantPrefs } from '../hooks/useLabs'
import { createPcmQueue, createUtteranceTracker, pickVoice, type PcmChunk, type SpeechLang } from './assistant-speech-pure'

// Argos speaking, in the window that asked (phase 6). Main sends what to say (assistant:speak)
// and this player says it: 'os' with the system's own voice through Web Speech, 'pcm' (a local
// engine's chunks, none yet) through an AudioContext. It reports how each ended, and stops at
// once, and tells main, when the user barges in. One utterance at a time; a message whose id
// is not the current one is dropped.

const tracker = createUtteranceTracker()
const pcm = createPcmQueue()

let speaking = false
const listeners = new Set<() => void>()
function setSpeaking(on: boolean): void {
  if (speaking === on) return
  speaking = on
  for (const l of listeners) l()
}
const subscribe = (l: () => void): (() => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

/** Whether Argos is speaking in this window now (the orb's speak state). */
export function useAssistantSpeaking(): boolean {
  return useSyncExternalStore(subscribe, () => speaking)
}

// ─── Web Speech ──────────────────────────────────────────────────────────────

/** The system's voices; empty until the engine has loaded them (Chromium does it lazily). */
function systemVoices(): SpeechSynthesisVoice[] {
  try {
    return typeof speechSynthesis === 'undefined' ? [] : speechSynthesis.getVoices()
  } catch {
    return []
  }
}

/** The voices, waiting a moment for the list to load. */
function loadedVoices(timeoutMs = 1500): Promise<SpeechSynthesisVoice[]> {
  const now = systemVoices()
  if (now.length || typeof speechSynthesis === 'undefined') return Promise.resolve(now)
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer)
      speechSynthesis.removeEventListener('voiceschanged', done)
      resolve(systemVoices())
    }
    const timer = setTimeout(done, timeoutMs)
    speechSynthesis.addEventListener('voiceschanged', done)
  })
}

/** Whether a system voice for the language is installed. */
export async function hasSystemVoice(lang: SpeechLang): Promise<boolean> {
  return pickVoice(await loadedVoices(), lang) !== null
}

/** Says `text` with a system voice; `done` once, unless it was cancelled (then never). */
async function sayWithSystemVoice(text: string, lang: SpeechLang, current: () => boolean, done: (r: AssistantSpeechEndReason) => void): Promise<void> {
  if (typeof speechSynthesis === 'undefined' || typeof SpeechSynthesisUtterance === 'undefined') return done('no-voice')
  const voice = pickVoice(await loadedVoices(), lang)
  if (!current()) return
  if (!voice) return done('no-voice')
  try {
    const u = new SpeechSynthesisUtterance(text)
    u.voice = voice
    u.lang = voice.lang
    u.onend = () => current() && done('done')
    // A cancel (ours, or another utterance's) ends with an error that is not a failure.
    u.onerror = (e) => {
      if (e.error === 'canceled' || e.error === 'interrupted') return
      if (current()) done('failed')
    }
    speechSynthesis.cancel()
    speechSynthesis.speak(u)
  } catch {
    done('failed')
  }
}

// ─── PCM ─────────────────────────────────────────────────────────────────────

let ctx: AudioContext | null = null
let sources: AudioBufferSourceNode[] = []
let playAt = 0
let lastSource: AudioBufferSourceNode | null = null

function stopPcm(): void {
  for (const s of sources) {
    s.onended = null
    try {
      s.stop()
    } catch {
      // Not started, or already over.
    }
  }
  sources = []
  lastSource = null
  playAt = 0
  if (ctx) void ctx.close().catch(() => undefined)
  ctx = null
}

/** Queues one chunk after what is already queued, gapless. `onLastPlayed` once the last has played. */
function playChunk(c: PcmChunk, onLastPlayed: () => void): void {
  if (!ctx) ctx = new AudioContext()
  const context = ctx
  if (c.samples.length > 0 && c.sampleRate > 0) {
    const buffer = context.createBuffer(1, c.samples.length, c.sampleRate)
    buffer.copyToChannel(new Float32Array(c.samples), 0)
    const source = context.createBufferSource()
    source.buffer = buffer
    source.connect(context.destination)
    playAt = Math.max(playAt, context.currentTime)
    source.start(playAt)
    playAt += buffer.duration
    sources.push(source)
    lastSource = source
    source.onended = () => {
      sources = sources.filter((s) => s !== source)
      if (c.last) onLastPlayed()
    }
    return
  }
  // An empty last chunk: over once what was queued has played.
  if (c.last) {
    if (lastSource && sources.includes(lastSource)) {
      const tail = lastSource
      const prev = tail.onended
      tail.onended = (ev) => {
        prev?.call(tail, ev)
        onLastPlayed()
      }
    } else onLastPlayed()
  }
}

// ─── The player ──────────────────────────────────────────────────────────────

function endUtterance(id: string, reason: AssistantSpeechEndReason): void {
  if (!tracker.end(id)) return
  setSpeaking(false)
  window.electronAPI.assistantSpeechEnded(id, reason)
}

let testResolve: ((r: 'cancelled') => void) | null = null

/** Stops whatever is being said here, without telling main. `keepPcm`: the PCM queue is
 *  already on the next utterance. */
function cancelLocal(keepPcm = false): void {
  const id = tracker.current()
  if (id) tracker.end(id)
  if (!keepPcm) pcm.stop()
  stopPcm()
  try {
    if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel()
  } catch {
    // Nothing to cancel.
  }
  setSpeaking(false)
  const t = testResolve
  testResolve = null
  t?.('cancelled')
}

function onSpeak(msg: AssistantSpeakMessage): void {
  if (!msg || typeof msg.id !== 'string') return
  if (msg.kind === 'os') {
    if (typeof msg.text !== 'string' || !msg.text) return
    // A new utterance replaces the one going on.
    cancelLocal()
    tracker.begin(msg.id)
    setSpeaking(true)
    const id = msg.id
    void sayWithSystemVoice(msg.text, msg.lang, () => tracker.isCurrent(id), (r) => endUtterance(id, r))
    return
  }
  if (msg.kind === 'pcm') {
    // In order, and only for the utterance being played; a late chunk of a stopped one is dropped.
    const ready = pcm.accept(msg)
    if (!ready.length) return
    if (!tracker.isCurrent(msg.id)) {
      cancelLocal(true)
      tracker.begin(msg.id)
      setSpeaking(true)
    }
    for (const c of ready) {
      try {
        playChunk(c, () => endUtterance(c.id, 'done'))
      } catch {
        endUtterance(c.id, 'failed')
        return
      }
    }
  }
}

function onStop(msg: { id: string }): void {
  if (!msg || typeof msg.id !== 'string' || !tracker.isCurrent(msg.id)) return
  pcm.stop(msg.id)
  cancelLocal()
}

/** The user talked, typed, clicked, pressed Escape, or the window hid: stop at once and tell
 *  main, which is waiting on this window. Nothing to do when nothing is being said. */
export function bargeSpeech(): void {
  if (!tracker.current() && !speaking) return
  cancelLocal()
  window.electronAPI.assistantSpeechBarge()
}

/** Cuts a running test short (Settings leaving the screen). */
export function stopSpeakTest(): void {
  if (testResolve) cancelLocal()
}

/** Says a fixed sentence through the same voice choice, for Settings' test. Resolves with
 *  how it ended; a barge or a new test cancels it. Main does not know about it. */
export async function speakTest(text: string, lang: SpeechLang): Promise<AssistantSpeechEndReason | 'cancelled'> {
  cancelLocal()
  const id = `test_${Date.now().toString(36)}`
  tracker.begin(id)
  setSpeaking(true)
  return new Promise((resolve) => {
    testResolve = resolve
    void sayWithSystemVoice(
      text,
      lang,
      () => tracker.isCurrent(id),
      (r) => {
        if (tracker.end(id)) setSpeaking(false)
        testResolve = null
        resolve(r)
      }
    )
  })
}

/**
 * Mounts the player in a window: listens to main, and barges in on a pointer down, a key
 * typed, Escape, the window hiding (and, in the small window, losing focus), the pref going
 * off, and unmounting.
 */
export function useAssistantSpeech(opts: { bargeOnBlur?: boolean } = {}): void {
  const prefs = useAssistantPrefs()
  const voiceOut = prefs?.voiceOut === true
  const bargeOnBlur = opts.bargeOnBlur === true

  useEffect(() => {
    const api = window.electronAPI
    const offSpeak = api.onAssistantSpeak(onSpeak)
    const offStop = api.onAssistantSpeechStop(onStop)
    const onPointer = (): void => bargeSpeech()
    const onKey = (e: KeyboardEvent): void => {
      // Typing, and Escape. A bare modifier is not typing (it may be the talk key).
      if (e.key === 'Escape' || e.key.length === 1 || e.key === 'Backspace' || e.key === 'Delete' || e.key === 'Enter') bargeSpeech()
    }
    const onHide = (): void => {
      if (document.visibilityState === 'hidden') bargeSpeech()
    }
    const onBlur = (): void => bargeSpeech()
    document.addEventListener('pointerdown', onPointer, true)
    document.addEventListener('keydown', onKey, true)
    document.addEventListener('visibilitychange', onHide)
    if (bargeOnBlur) window.addEventListener('blur', onBlur)
    return () => {
      offSpeak()
      offStop()
      document.removeEventListener('pointerdown', onPointer, true)
      document.removeEventListener('keydown', onKey, true)
      document.removeEventListener('visibilitychange', onHide)
      if (bargeOnBlur) window.removeEventListener('blur', onBlur)
      bargeSpeech()
    }
  }, [bargeOnBlur])

  useEffect(() => {
    if (!voiceOut) bargeSpeech()
  }, [voiceOut])
}

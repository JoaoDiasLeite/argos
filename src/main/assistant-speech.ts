import { randomUUID } from 'crypto'
import type { WebContents } from 'electron'
import {
  createSpeechController,
  type SpeakResult,
  type SpeechController,
  type SpeechEngine,
  type SpeechLang,
  type SpeechTarget,
  type StopReason
} from './assistant-speech-pure'
import type { AssistantVoiceEngine } from './assistant-prefs-pure'

// Argos's voice out (phase 6): one utterance at a time, sent to the window that asked. The
// rules and the message shapes are in assistant-speech-pure.ts; this file holds the one
// controller and turns a WebContents into the window it speaks in.
//
// speak() is called by assistant-ipc.ts only at the end of a successful answer to a question
// the user asked, with voice out on. Never for a notice or the morning line (speaking those
// is a later decision), and never broadcast: the text is model text, for the asking window.
//
// A new engine is one file implementing SpeechEngine, registered with registerSpeechEngine.
// The 'local' one (sherpa-onnx Piper, in a worker like companion-voice-worker.ts) waits on a
// listening test and the espeak-ng GPL-3 check (see assistant-speech-pure.ts);
// sherpa-onnx-node.d.ts declares no TTS types yet.

/** The system's voices, spoken by the window itself through Web Speech. Only the window
 *  knows which voices it has: it answers 'no-voice' when none matches the language. */
const OS_ENGINE: SpeechEngine = {
  id: 'os',
  available: async () => true,
  synthesize: async () => 'renderer'
}

const engines: SpeechEngine[] = [OS_ENGINE]
let controller: SpeechController | null = null

export function registerSpeechEngine(engine: SpeechEngine): void {
  engines.push(engine)
  controller?.register(engine)
}

export interface AssistantSpeechDeps {
  /** The gate and the voice-out pref, read at every step. */
  voiceOutOn: () => boolean
  engine: () => AssistantVoiceEngine
  /** Speaking started or ended: the presence the orb and the summon window show. */
  onSpeaking: (speaking: boolean) => void
}

/** Sets up the one controller; assistant-ipc.ts calls it once. */
export function startAssistantSpeech(deps: AssistantSpeechDeps): void {
  controller = createSpeechController({
    voiceOutOn: deps.voiceOutOn,
    engine: deps.engine,
    newId: () => `sp_${randomUUID().replace(/-/g, '').slice(0, 16)}`,
    onSpeaking: deps.onSpeaking
  })
  for (const e of engines) controller.register(e)
}

// The same target object per window, so its answer is matched to what was sent to it.
const targets = new WeakMap<WebContents, SpeechTarget>()
function targetOf(wc: WebContents): SpeechTarget {
  let t = targets.get(wc)
  if (!t) {
    t = {
      alive: () => !wc.isDestroyed(),
      send: (channel: string, msg: unknown) => {
        if (!wc.isDestroyed()) wc.send(channel, msg)
      }
    } as SpeechTarget
    targets.set(wc, t)
    // A window that goes mid-speech ends it.
    wc.once('destroyed', () => {
      const c = controller
      if (c && c.current()?.target === t) c.stop('user')
    })
  }
  return t
}

/** Speaks `text` (cleaned by speechText) in `target`; resolves when it ended or stopped. */
export function speak(text: string, lang: SpeechLang, target: WebContents): Promise<SpeakResult> {
  if (!controller) return Promise.resolve({ ok: false, reason: 'off' })
  return controller.speak(text, lang, targetOf(target))
}

/** Stops what is being said, wherever. Safe to call when nothing is. */
export function stopSpeaking(reason: StopReason): void {
  controller?.stop(reason)
}

/** `assistant:speech-ended` from a window. */
export function speechEnded(sender: WebContents, raw: unknown): void {
  const t = targets.get(sender)
  if (t) controller?.ended(t, raw)
}

/** Something is being said in a window (not while an engine still synthesizes). */
export function isSpeaking(): boolean {
  return controller?.speaking() ?? false
}

import type { MessageKey } from '../../../shared/i18n'
import { byPlatform } from '../../../shared/platform-text'

// Push-to-talk to Argos (phase 6), the state machine with no audio and no window in it: what a
// press, a release and a cancel do, and the short moment the user has to cancel before what
// they said is sent. Pure, so the guarantees can be tested:
//   - a transcript only ever becomes text for the line to ask (never a card's button: rule 1;
//     the only effect a step can have is `send`, and that is the line, not a card);
//   - every way out of a hold (cancel, blur, the pref off) lands on 'idle';
//   - nothing is sent before the countdown ends, and typing or Escape ends it unsent.

/** How long the transcript sits in the line, visibly, before it is sent. */
export const SEND_DELAY_MS = 1500
/** A hold shorter than this was a tap: dropped without transcribing. */
export const MIN_HOLD_MS = 250

/** Why nothing came of a hold, said in a line under the button (companion.voice.* strings). */
export type VoiceNotice =
  | 'none'
  | 'denied'
  | 'noDevice'
  | 'micFailed'
  | 'needsModel'
  | 'unsupported'
  | 'unavailable'
  | 'transcribeFailed'

export type VoiceState =
  | { kind: 'idle'; notice?: VoiceNotice }
  /** Pressed: the microphone is opening. */
  | { kind: 'starting'; at: number }
  | { kind: 'recording'; at: number }
  | { kind: 'transcribing' }
  /** The transcript is in the line and goes in SEND_DELAY_MS unless cancelled. */
  | { kind: 'countdown'; at: number }

export type VoiceEvent =
  | { type: 'press'; now: number }
  | { type: 'opened'; now: number }
  | { type: 'release'; now: number }
  | { type: 'failed'; notice: VoiceNotice }
  | { type: 'result'; now: number; text: string }
  | { type: 'cancel' }
  | { type: 'edit' }
  | { type: 'tick'; now: number }
  | { type: 'dismiss' }

export interface VoiceStep {
  state: VoiceState
  /** Send the line as it stands now. Set only by a tick that ends the countdown. */
  send?: true
}

export const IDLE: VoiceState = { kind: 'idle' }

/** What the phase sent to main says: the microphone open (or opening), or the transcription. */
export function voicePhaseOf(s: VoiceState): 'idle' | 'recording' | 'transcribing' {
  return s.kind === 'starting' || s.kind === 'recording' ? 'recording' : s.kind === 'transcribing' ? 'transcribing' : 'idle'
}

/** Whether a press should start a hold now. */
export function canPress(s: VoiceState): boolean {
  return s.kind === 'idle' || s.kind === 'countdown'
}

export function voiceStep(s: VoiceState, e: VoiceEvent): VoiceStep {
  switch (e.type) {
    case 'press':
      // From a countdown too: talking again cancels the send, and the new words follow.
      return { state: canPress(s) ? { kind: 'starting', at: e.now } : s }
    case 'opened':
      return { state: s.kind === 'starting' ? { kind: 'recording', at: e.now } : s }
    case 'release':
      // Released while the microphone was still opening: nothing was heard. A tap: dropped.
      if (s.kind === 'starting') return { state: IDLE }
      if (s.kind === 'recording') return { state: e.now - s.at < MIN_HOLD_MS ? IDLE : { kind: 'transcribing' } }
      return { state: s }
    case 'failed':
      return { state: s.kind === 'starting' || s.kind === 'recording' || s.kind === 'transcribing' ? { kind: 'idle', notice: e.notice } : s }
    case 'result':
      if (s.kind !== 'transcribing') return { state: s }
      return { state: e.text.trim() ? { kind: 'countdown', at: e.now } : { kind: 'idle', notice: 'none' } }
    case 'cancel':
      return { state: IDLE }
    case 'edit':
      return { state: s.kind === 'countdown' ? IDLE : s }
    case 'tick':
      if (s.kind === 'countdown' && e.now - s.at >= SEND_DELAY_MS) return { state: IDLE, send: true }
      return { state: s }
    case 'dismiss':
      return { state: s.kind === 'idle' && s.notice ? IDLE : s }
  }
}

/** Milliseconds left of the countdown, 0 when there is none. */
export function countdownLeft(s: VoiceState, now: number): number {
  return s.kind === 'countdown' ? Math.max(0, SEND_DELAY_MS - (now - s.at)) : 0
}

/** The key held in the line to ask: Ctrl+Space. */
export function isTalkKey(e: { ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean; code: string }): boolean {
  return e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && e.code === 'Space'
}

/** Releasing either key of the combination ends the hold. */
export function isTalkKeyRelease(e: { code: string }): boolean {
  return e.code === 'Space' || e.code === 'ControlLeft' || e.code === 'ControlRight'
}

/** Appends the transcript to what the line already holds. */
export function joinDraft(draft: string, text: string): string {
  const t = text.trim()
  const d = draft.trimEnd()
  return d ? `${d} ${t}` : t
}

/** The i18n key for a notice. Windows and macOS each name their own settings; any other
 *  platform gets wording that points at no particular OS. */
export function noticeKey(n: VoiceNotice, platform: string): MessageKey {
  switch (n) {
    case 'none':
      return 'app.assistant.voice.none'
    case 'denied':
      return byPlatform(platform, {
        windows: 'companion.voice.denied',
        mac: 'companion.voice.deniedMac',
        other: 'companion.voice.deniedOther'
      })
    case 'noDevice':
      return byPlatform(platform, {
        windows: 'companion.voice.noDevice',
        mac: 'companion.voice.noDeviceMac',
        other: 'companion.voice.noDeviceOther'
      })
    case 'micFailed':
      return byPlatform(platform, {
        windows: 'companion.voice.micFailed',
        mac: 'companion.voice.micFailedMac',
        other: 'companion.voice.micFailedOther'
      })
    case 'needsModel':
      return 'companion.voice.needsModel'
    case 'unsupported':
      return 'companion.voice.unsupported'
    case 'unavailable':
      return 'app.assistant.voice.unavailable'
    case 'transcribeFailed':
      return 'companion.voice.transcribeFailed'
  }
}

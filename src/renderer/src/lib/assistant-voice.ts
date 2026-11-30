import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { CompanionVoiceStatus } from '../types'
import { MicrophoneError, startRecording, type Recording } from '../companion/recorder'
import { MAX_RECORD_MS } from '../../../shared/companion-wav'
import { IS_DARWIN } from './platform'
import { bargeSpeech } from './assistant-speech'
import { IDLE, canPress, isTalkKeyRelease, voicePhaseOf, voiceStep, type VoiceEvent, type VoiceNotice, type VoiceState } from './assistant-voice-pure'

// Push-to-talk to Argos (phase 6), the window's side. Hold the mic button, or Ctrl+Space in
// the line to ask: the microphone opens while held and closes on release, the clip is
// transcribed on this computer by main (assistant:voice-transcribe, the companion's local
// dictation), and the text goes into the line to ask, then is sent after a short moment to
// cancel. It only ever fills that line: nothing here can click a card (rule 1), and no model
// is asked until the line is sent, as if typed.
//
// A hold is always released: on blur, on the window hiding, on the pref going off, on unmount
// and on Escape. Every end sends phase 'idle', and the media tracks are stopped.

const api = window.electronAPI

// ─── What the orb outside the line shows ─────────────────────────────────────

let uiPhase: 'idle' | 'recording' | 'transcribing' = 'idle'
const uiListeners = new Set<() => void>()
function setUiPhase(p: typeof uiPhase): void {
  if (uiPhase === p) return
  uiPhase = p
  for (const l of uiListeners) l()
}
const subscribeUi = (l: () => void): (() => void) => {
  uiListeners.add(l)
  return () => uiListeners.delete(l)
}

/** Push-to-talk's phase in this window: the orb listens while recording and thinks while
 *  transcribing. */
export function useAssistantVoicePhase(): 'idle' | 'recording' | 'transcribing' {
  return useSyncExternalStore(subscribeUi, () => uiPhase)
}

// ─── The hook ────────────────────────────────────────────────────────────────

export type PressSource = 'pointer' | 'key' | 'button-key'

export interface AssistantVoice {
  state: VoiceState
  /** The microphone's level, 0..1, while recording. */
  level: number
  status: CompanionVoiceStatus | null
  /** The recognizer is not loaded yet: the first transcription takes a few seconds more. */
  preparing: boolean
  press: (source: PressSource) => void
  release: () => void
  /** Drops the hold or the countdown. */
  cancel: () => void
  /** The user typed in the line: a countdown ends unsent. */
  edit: () => void
  dismiss: () => void
  install: () => void
  cancelInstall: () => void
}

interface Options {
  /** The pref (voice in) and the gate: off releases everything. */
  enabled: boolean
  /** The transcript: put it in the line. */
  onText: (text: string) => void
  /** The countdown ended: send the line as it stands. */
  onSend: () => void
}

/** 0..1 from the microphone's RMS (the companion's meter scale, -60 dBFS to 0). */
function meter(rms: number): number {
  if (!(rms > 0)) return 0
  return Math.min(1, Math.max(0, (20 * Math.log10(rms) + 60) / 60))
}

export function useAssistantVoice({ enabled, onText, onSend }: Options): AssistantVoice {
  const [state, setStateRaw] = useState<VoiceState>(IDLE)
  const [level, setLevel] = useState(0)
  const [status, setStatus] = useState<CompanionVoiceStatus | null>(null)
  const [preparing, setPreparing] = useState(false)
  const stateRef = useRef<VoiceState>(IDLE)
  const statusRef = useRef<CompanionVoiceStatus | null>(null)
  const statusPromise = useRef<Promise<CompanionVoiceStatus | null>>(Promise.resolve(null))
  const recording = useRef<Recording | null>(null)
  const source = useRef<PressSource | null>(null)
  const hardStop = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** Bumped by every press and every cancel: an async step that finds it moved on stops. */
  const attempt = useRef(0)
  const onTextRef = useRef(onText)
  onTextRef.current = onText
  const onSendRef = useRef(onSend)
  onSendRef.current = onSend

  const dispatch = useCallback((e: VoiceEvent): void => {
    const step = voiceStep(stateRef.current, e)
    if (step.state !== stateRef.current) {
      stateRef.current = step.state
      setStateRaw(step.state)
      setUiPhase(voicePhaseOf(step.state))
    }
    if (step.send) onSendRef.current()
  }, [])

  const putStatus = useCallback((s: CompanionVoiceStatus | null): void => {
    statusRef.current = s
    setStatus(s)
  }, [])

  const phase = (p: 'idle' | 'recording' | 'transcribing'): void => api.assistantVoicePhase(p)

  const clearHardStop = (): void => {
    if (hardStop.current) clearTimeout(hardStop.current)
    hardStop.current = null
  }

  /** Lets go of the microphone and ends the attempt; never leaves the phase up. */
  const abort = useCallback((): void => {
    attempt.current++
    clearHardStop()
    recording.current?.cancel()
    recording.current = null
    source.current = null
    setLevel(0)
    setPreparing(false)
  }, [])

  const fail = useCallback(
    (notice: VoiceNotice): void => {
      abort()
      dispatch({ type: 'failed', notice })
      phase('idle')
    },
    [abort, dispatch]
  )

  const cancel = useCallback((): void => {
    const was = stateRef.current.kind
    abort()
    dispatch({ type: 'cancel' })
    if (was !== 'idle') phase('idle')
  }, [abort, dispatch])

  const release = useCallback((): void => {
    const s = stateRef.current
    if (s.kind === 'starting') return cancel()
    if (s.kind !== 'recording') return
    const mine = attempt.current
    const rec = recording.current
    recording.current = null
    source.current = null
    clearHardStop()
    setLevel(0)
    const after = voiceStep(s, { type: 'release', now: Date.now() }).state
    if (after.kind !== 'transcribing' || !rec) {
      // A tap.
      rec?.cancel()
      dispatch({ type: 'cancel' })
      phase('idle')
      return
    }
    dispatch({ type: 'release', now: Date.now() })
    setPreparing(!(statusRef.current?.warm ?? false))
    phase('transcribing')
    void (async () => {
      try {
        // The status asked for when the button went down: no round trip to wait on here.
        const st = await statusPromise.current
        if (attempt.current !== mine) return rec.cancel()
        if (st && !st.platformSupported) {
          rec.cancel()
          return fail('unsupported')
        }
        if (st && !st.available) {
          rec.cancel()
          return fail('needsModel')
        }
        const wav = await rec.stop()
        if (attempt.current !== mine) return
        const r = await api.assistantVoiceTranscribe(wav)
        if (attempt.current !== mine) return
        if (!r.ok) {
          if (r.error === 'unavailable') {
            const now = await api.companion.voiceStatus().catch(() => null)
            if (attempt.current !== mine) return
            if (now) putStatus(now)
            return fail(now && !now.available ? 'needsModel' : 'unavailable')
          }
          return fail('transcribeFailed')
        }
        if (r.noSpeech || !r.text.trim()) {
          dispatch({ type: 'result', now: Date.now(), text: '' })
        } else {
          // Into the line first, then the countdown: it is on screen for the whole moment.
          onTextRef.current(r.text)
          dispatch({ type: 'result', now: Date.now(), text: r.text })
        }
        setPreparing(false)
        phase('idle')
      } catch {
        if (attempt.current === mine) fail('transcribeFailed')
      }
    })()
  }, [cancel, dispatch, fail, putStatus])

  const press = useCallback(
    (from: PressSource): void => {
      if (!enabled || !canPress(stateRef.current)) return
      const mine = ++attempt.current
      source.current = from
      dispatch({ type: 'press', now: Date.now() })
      // Argos stops speaking for whoever talks, and the recognizer loads meanwhile.
      bargeSpeech()
      api.assistantVoicePrepare()
      phase('recording')
      const cached = statusRef.current
      statusPromise.current = api.companion
        .voiceStatus()
        .then((s) => {
          if (attempt.current === mine || !statusRef.current) putStatus(s)
          return s
        })
        .catch(() => null)
      void (async () => {
        // Known to be missing: say so without opening the microphone for nothing. The status
        // is read afresh first, in case the model has been installed since.
        if (cached && (!cached.available || !cached.platformSupported)) {
          const fresh = await statusPromise.current
          if (attempt.current !== mine) return
          if (fresh && !fresh.platformSupported) return fail('unsupported')
          if (fresh && !fresh.available) return fail('needsModel')
        }
        // macOS asks once per app, and getUserMedia alone does not raise that prompt.
        if (IS_DARWIN) {
          const access = await api.ensureMicrophoneAccess().catch(() => 'unsupported' as const)
          if (attempt.current !== mine) return
          if (access === 'denied' || access === 'restricted') return fail('denied')
        }
        let rec: Recording
        try {
          rec = await startRecording((rms) => attempt.current === mine && setLevel(meter(rms)))
        } catch (e) {
          if (attempt.current !== mine) return
          const kind = e instanceof MicrophoneError ? e.kind : 'failed'
          return fail(kind === 'denied' ? 'denied' : kind === 'no-device' ? 'noDevice' : 'micFailed')
        }
        // Released, cancelled or blurred while it opened: the tracks go at once.
        if (attempt.current !== mine) return rec.cancel()
        recording.current = rec
        dispatch({ type: 'opened', now: Date.now() })
        hardStop.current = setTimeout(() => release(), MAX_RECORD_MS)
      })()
    },
    [dispatch, enabled, fail, putStatus, release]
  )

  const edit = useCallback((): void => dispatch({ type: 'edit' }), [dispatch])
  const dismiss = useCallback((): void => dispatch({ type: 'dismiss' }), [dispatch])

  // The countdown.
  useEffect(() => {
    if (state.kind !== 'countdown') return
    const id = setInterval(() => dispatch({ type: 'tick', now: Date.now() }), 100)
    return () => clearInterval(id)
  }, [state.kind, dispatch])

  // Release on: the pref or gate off, the window hiding, losing focus, Escape, unmount.
  useEffect(() => {
    if (!enabled) {
      if (stateRef.current.kind !== 'idle' || recording.current) cancel()
      return
    }
    const onHide = (): void => {
      if (document.visibilityState === 'hidden' && stateRef.current.kind !== 'idle') cancel()
    }
    const onBlur = (): void => {
      const k = stateRef.current.kind
      if (k === 'starting' || k === 'recording' || k === 'transcribing') cancel()
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && stateRef.current.kind !== 'idle') {
        e.preventDefault()
        // The window's own Escape (hide the summon window) is not for this press.
        e.stopPropagation()
        cancel()
      }
    }
    const onKeyUp = (e: KeyboardEvent): void => {
      if (source.current === 'key' && isTalkKeyRelease(e)) release()
    }
    document.addEventListener('visibilitychange', onHide)
    window.addEventListener('blur', onBlur)
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('keyup', onKeyUp, true)
    return () => {
      document.removeEventListener('visibilitychange', onHide)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('keyup', onKeyUp, true)
    }
  }, [enabled, cancel, release])

  useEffect(
    () => () => {
      // Unmount: the microphone is not left open, and main hears 'idle'.
      const was = stateRef.current.kind
      attempt.current++
      clearHardStop()
      recording.current?.cancel()
      recording.current = null
      if (was !== 'idle') api.assistantVoicePhase('idle')
      setUiPhase('idle')
    },
    []
  )

  // The model's download: the summon window is not sent its progress, so it is asked for.
  const downloading = status?.downloading === true
  useEffect(() => {
    if (!downloading) return
    const id = setInterval(() => {
      void api.companion
        .voiceStatus()
        .then(putStatus)
        .catch(() => undefined)
    }, 1000)
    return () => clearInterval(id)
  }, [downloading, putStatus])
  // Installed: the line that said it was missing goes.
  useEffect(() => {
    if (status?.available && stateRef.current.kind === 'idle' && (stateRef.current as { notice?: VoiceNotice }).notice === 'needsModel') dispatch({ type: 'dismiss' })
  }, [status?.available, dispatch])

  const install = useCallback((): void => {
    const base = statusRef.current
    if (base) putStatus({ ...base, downloading: true, progress: null, error: null })
    void api.companion
      .voiceInstall()
      .then(putStatus)
      .catch(() => undefined)
  }, [putStatus])
  const cancelInstall = useCallback((): void => {
    void api.companion
      .voiceCancelInstall()
      .then(putStatus)
      .catch(() => undefined)
  }, [putStatus])

  return { state, level, status, preparing, press, release, cancel, edit, dismiss, install, cancelInstall }
}

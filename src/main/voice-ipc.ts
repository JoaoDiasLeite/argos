/**
 * The companion's dictation (companion-voice.ts) and the microphone: the voice models,
 * the bubble's recording phases, the session's permission handlers (the bubble's
 * dictation and Argos's push-to-talk) and macOS's own microphone gate. The voice-progress
 * sink is set in registerVoiceIpc; the assistant is read through a getter, as it is
 * created after this registers.
 */
import { ipcMain, session, shell, systemPreferences } from 'electron'
import { getConfig } from './config'
import type { AssistantIpcHandle } from './assistant-ipc'
import { isCompanionBubble, sendToBubble, setVoicePhase } from './companion-window'
import type { CompanionVoicePhase } from './companion-types'
import { MAX_CLIP_BYTES } from './companion-voice-pure'
import { micAllowedFor, type MicSurface } from './assistant-speech-pure'
import { cancelVoiceInstall, installVoiceModels, prepareVoice, setVoiceProgressListener, transcribe, voiceStatus } from './companion-voice'
import { microphoneAccessFromStatus, microphoneSettingsUrl, type MicrophoneAccess } from './main-window-pure'
import { sendToMainWindow } from './main-window'
import { permissionGranted } from './window-trust-pure'

export interface VoiceIpcDeps {
  /** A getter: the assistant is created after this registers, and is read only when asked. */
  assistant: () => AssistantIpcHandle
}
// Set by registerVoiceIpc, which index.ts calls while it loads: before whenReady installs
// the microphone permission that reads it.
let deps: VoiceIpcDeps

const VOICE_PHASES: readonly CompanionVoicePhase[] = ['idle', 'recording', 'transcribing']

/**
 * The microphone, audio only, for two uses (assistant-speech-pure.ts micAllowedFor): the
 * companion's bubble with dictation on (plan §8), and Argos's push-to-talk in the main
 * window or the summon window with its gate and voice in on (never the orb). Of every other
 * permission only clipboard writes are granted (the terminals and the Copy buttons use them,
 * window-trust-pure.ts); the rest is refused. The check handler is set too:
 * navigator.permissions and some getUserMedia paths consult it, not the request handler.
 */
export function installMicrophonePermission(): void {
  const ses = session.defaultSession
  const micAllowed = (contents: Electron.WebContents | null): boolean => {
    if (!contents) return false
    const surface: MicSurface = isCompanionBubble(contents) ? 'bubble' : deps.assistant().micSurfaceOf(contents)
    return micAllowedFor(surface, {
      companionVoice: getConfig().companion.voice,
      assistantGate: deps.assistant().gateOn(),
      voiceIn: getConfig().assistantPrefs.voiceIn
    })
  }
  ses.setPermissionRequestHandler((contents, permission, callback, details) => {
    if (permission !== 'media') return callback(permissionGranted(permission))
    const types = (details as Electron.MediaAccessPermissionRequest).mediaTypes ?? []
    callback(micAllowed(contents) && types.length > 0 && types.every((t) => t === 'audio'))
  })
  ses.setPermissionCheckHandler((contents, permission, _origin, details) => {
    if (permission !== 'media') return permissionGranted(permission)
    return micAllowed(contents) && (details as { mediaType?: string }).mediaType !== 'video'
  })
}

/** Registers the handlers and the voice-progress sink; called once, from index.ts as it loads. */
export function registerVoiceIpc(d: VoiceIpcDeps): void {
  deps = d

  setVoiceProgressListener((status) => {
    sendToBubble('companion:voice-progress', status)
    sendToMainWindow('companion:voice-progress', status)
  })

  ipcMain.handle('companion:voice-status', () => voiceStatus())

  ipcMain.handle('companion:voice-install', () => installVoiceModels())

  ipcMain.handle('companion:voice-cancel-install', () => cancelVoiceInstall())

  ipcMain.handle('companion:voice-transcribe', async (e, clip: unknown) => {
    // Only the bubble records; only it may ask, and only with voice on.
    if (!isCompanionBubble(e.sender) || !getConfig().companion.voice) return { ok: false, error: 'unavailable' }
    const bytes =
      clip instanceof ArrayBuffer ? new Uint8Array(clip) : clip instanceof Uint8Array ? clip : null
    if (!bytes) return { ok: false, error: 'invalid' }
    if (bytes.byteLength > MAX_CLIP_BYTES) return { ok: false, error: 'too-long' }
    return transcribe(bytes)
  })

  // Recording started: load the recognizer meanwhile, so the first dictation does not wait.
  ipcMain.on('companion:voice-prepare', (e) => {
    if (isCompanionBubble(e.sender) && getConfig().companion.voice) prepareVoice()
  })

  ipcMain.on('companion:voice-phase', (e, phase: unknown) => {
    if (!isCompanionBubble(e.sender) || !VOICE_PHASES.includes(phase as CompanionVoicePhase)) return
    setVoicePhase(phase as CompanionVoicePhase)
  })

  // macOS gates the microphone per app (TCC) on top of the session handlers above: until
  // the user answers the system prompt, getUserMedia gets silence or an error. The renderer
  // asks here before it starts recording. Elsewhere there is no app-level gate to ask.
  ipcMain.handle('mic:ensure-access', async (): Promise<MicrophoneAccess> => {
    if (process.platform !== 'darwin') return 'granted'
    try {
      const known = microphoneAccessFromStatus(systemPreferences.getMediaAccessStatus('microphone'))
      if (known) return known
      return (await systemPreferences.askForMediaAccess('microphone')) ? 'granted' : 'denied'
    } catch {
      return 'unsupported'
    }
  })

  // The OS page where the microphone is granted to apps, for a user who said no once.
  ipcMain.handle('mic:open-settings', async () => {
    const url = microphoneSettingsUrl(process.platform)
    if (url) await shell.openExternal(url).catch(() => {})
  })
}

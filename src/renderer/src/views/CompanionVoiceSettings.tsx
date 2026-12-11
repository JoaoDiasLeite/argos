// Settings → Companheiro, the dictation rows under Voice dictation (docs/COMPANION_PLAN.md
// §4.2): the dictation shortcut, and where the speech model comes from (meeting-notes'
// copy, or Argos's own after a one-time 564 MB download). Both step in under the switch
// and are disabled while it is off (SYSTEM-DESIGN.md §10); the model's state is on its
// label line, and Download is its button only while the model is missing.
import type { CompanionPrefs } from '../types'
import { useT } from '../i18n'
import Hint from '../components/Hint'
import Select from '../components/Select'
import { displayAccelerator } from '../lib/platform'
import { AUTO_DICTATION_SHORTCUT } from '../lib/accelerator'
import { useVoiceStatus } from '../companion/dictation'

const api = window.electronAPI.companion

export default function CompanionVoiceSettings({
  prefs,
  busy,
  registeredShortcut,
  onChange
}: {
  prefs: CompanionPrefs
  busy: boolean
  /** The dictation accelerator main got ('' if none). */
  registeredShortcut: string
  onChange: (patch: Partial<CompanionPrefs>) => void
}) {
  const t = useT()
  const off = !prefs.voice
  // Not probed while dictation is off: the first probe loads the speech engine.
  const [status, refresh] = useVoiceStatus(!off)

  // The model's state for the label line, with a dot for a health state; a folder (the
  // one second line a row has) or a failure goes under it.
  const model = ((): { value: string; state?: 'ok' | 'err'; dir?: string; error?: string } => {
    if (!status) return { value: off ? '' : t('settings.companion.voice.model.checking') }
    if (!status.platformSupported) return { value: t('settings.companion.voice.model.unsupported'), state: 'err' }
    if (status.modelSource === 'meeting-notes') return { value: t('settings.companion.voice.model.meetingNotes'), state: 'ok' }
    if (status.modelSource === 'argos' && status.modelDir) return { value: t('settings.companion.voice.model.ready'), state: 'ok', dir: status.modelDir }
    if (status.error && !status.downloading)
      return { value: t('settings.companion.voice.model.missing'), error: t('settings.companion.voice.model.failed', { error: status.error }) }
    return { value: t('settings.companion.voice.model.missing') }
  })()

  const p = status?.downloading ? status.progress : null

  return (
    <>
      <div className={`srow sub${off ? ' off' : ''}`}>
        <div className="srow-text">
          <span className="srow-label">
            {t('settings.companion.voice.shortcut.label')}
            {/* Said only when it needs saying, as the row's state after the label: none could
                be registered, or the OS handed out another combination than the one chosen.
                The full sentence is the tooltip. */}
            {!off && !registeredShortcut && (
              <span className="srow-value err" role="status" title={t('settings.companion.voice.shortcut.failed')} aria-label={t('settings.companion.voice.shortcut.failed')}>
                {t('settings.shortcut.notRegistered')}
              </span>
            )}
            {!off &&
              registeredShortcut &&
              displayAccelerator(registeredShortcut) !== displayAccelerator(prefs.voiceShortcut || AUTO_DICTATION_SHORTCUT) && (
                <span
                  className="srow-value warn"
                  role="status"
                  title={t('settings.shortcut.busy', {
                    wanted: displayAccelerator(prefs.voiceShortcut || AUTO_DICTATION_SHORTCUT),
                    shortcut: displayAccelerator(registeredShortcut)
                  })}
                  aria-label={t('settings.shortcut.busy', {
                    wanted: displayAccelerator(prefs.voiceShortcut || AUTO_DICTATION_SHORTCUT),
                    shortcut: displayAccelerator(registeredShortcut)
                  })}
                >
                  {t('settings.shortcut.using', { shortcut: displayAccelerator(registeredShortcut) })}
                </span>
              )}
            <Hint text={t('settings.companion.voice.shortcut.hint')} />
          </span>
        </div>
        {/* Never one of Teams' Ctrl+Shift letters (M/A/S/E/K/O/D/H/B). */}
        <div className="srow-end">
          <Select
            value={prefs.voiceShortcut}
            disabled={busy || off}
            onChange={(e) => onChange({ voiceShortcut: e.target.value })}
            aria-label={t('settings.companion.voice.shortcut.label')}
          >
            <option value="">{t('settings.companion.voice.shortcut.auto', { shortcut: displayAccelerator(AUTO_DICTATION_SHORTCUT) })}</option>
            <option value="Ctrl+Alt+S">{displayAccelerator('Ctrl+Alt+S')}</option>
            <option value="Ctrl+Shift+Alt+S">{displayAccelerator('Ctrl+Shift+Alt+S')}</option>
            <option value="Ctrl+Alt+V">{displayAccelerator('Ctrl+Alt+V')}</option>
            <option value="Ctrl+Alt+M">{displayAccelerator('Ctrl+Alt+M')}</option>
          </Select>
        </div>
      </div>
      <div className={`srow sub${off ? ' off' : ''}`}>
        <div className="srow-text">
          <span className="srow-label">
            {t('settings.companion.voice.model.label')}
            {model.value && <span className={`srow-value${model.state ? ' ' + model.state : ''}`}>{model.value}</span>}
          </span>
          {model.dir && <code className="settings-path">{model.dir}</code>}
          {model.error && <span className="help settings-error settings-voice-model">{model.error}</span>}
          {p && (
            <span className="settings-voice-progress">
              <span
                className="settings-voice-bar"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round((p.received / Math.max(1, p.total)) * 100)}
              >
                <i style={{ width: `${p.phase === 'extract' ? 100 : Math.min(100, (p.received / Math.max(1, p.total)) * 100)}%` }} />
              </span>
              <span className="help settings-voice-mb">
                {p.phase === 'extract'
                  ? t('companion.voice.extracting')
                  : t('companion.voice.progress', { received: Math.round(p.received / 1e6), total: Math.round(p.total / 1e6) })}
              </span>
            </span>
          )}
        </div>
        {status?.downloading ? (
          <div className="srow-end">
            <button type="button" className="btn-ghost small" onClick={() => void api.voiceCancelInstall().then(refresh)}>
              {t('settings.companion.voice.model.cancel')}
            </button>
          </div>
        ) : status && !status.modelPresent && status.platformSupported ? (
          <div className="srow-end">
            <button type="button" className="btn-ghost small" disabled={off} onClick={() => void api.voiceInstall().then(refresh)}>
              {t('settings.companion.voice.model.download')}
            </button>
          </div>
        ) : null}
      </div>
    </>
  )
}

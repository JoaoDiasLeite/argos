import { useT } from '../../i18n'
import { IS_DARWIN } from '../../lib/platform'
import { noticeKey, SEND_DELAY_MS } from '../../lib/assistant-voice-pure'
import type { AssistantVoice } from '../../lib/assistant-voice'

// Hold to talk (phase 6): the mic button beside the line to ask, and the line under it that
// says what is going on. The transcript lands in the line to ask (AssistantAskLine owns it);
// nothing here reaches a card.

/** The hold-to-talk button. Pointer down opens the microphone, up (or leaving) closes it. */
export function AssistantMic({ voice, disabled, onReleased }: { voice: AssistantVoice; disabled?: boolean; onReleased?: () => void }) {
  const t = useT()
  const live = voice.state.kind === 'starting' || voice.state.kind === 'recording'
  const release = (): void => {
    voice.release()
    onReleased?.()
  }
  return (
    <button
      type="button"
      className={`btn-ghost assistant-mic${live ? ' on' : ''}`}
      style={live ? ({ '--level': voice.level.toFixed(2) } as React.CSSProperties) : undefined}
      disabled={disabled && !live}
      aria-pressed={live}
      aria-label={t('app.assistant.voice.hold')}
      title={t('app.assistant.voice.holdTitle')}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        // The line keeps the focus; the pointer is followed until it is let go, wherever it is.
        e.preventDefault()
        try {
          e.currentTarget.setPointerCapture(e.pointerId)
        } catch {
          // A pointer that is already gone.
        }
        voice.press('pointer')
      }}
      onPointerUp={release}
      onLostPointerCapture={release}
      onPointerCancel={() => {
        voice.cancel()
        onReleased?.()
      }}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
          e.preventDefault()
          voice.press('button-key')
        } else if (e.key === ' ' || e.key === 'Enter') e.preventDefault()
      }}
      onKeyUp={(e) => {
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault()
          release()
        }
      }}
      onBlur={() => live && voice.cancel()}
    >
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="9" y="3" width="6" height="11" rx="3" />
        <path d="M5 11a7 7 0 0 0 14 0" />
        <path d="M12 18v3" />
      </svg>
    </button>
  )
}

/** What the voice is doing, under the line: listening, transcribing, the send countdown with
 *  its Cancel, or why nothing came of it (with the model's download when that is why). */
export function AssistantVoiceLine({ voice }: { voice: AssistantVoice }) {
  const t = useT()
  const s = voice.state
  const p = voice.status?.downloading ? voice.status.progress : null
  if (s.kind === 'starting' || s.kind === 'recording') {
    return (
      <p className="assistant-voice-line" role="status">
        {t('app.assistant.voice.listening')}
      </p>
    )
  }
  if (s.kind === 'transcribing') {
    return (
      <p className="assistant-voice-line" role="status">
        {t(voice.preparing ? 'companion.voice.preparing' : 'companion.voice.transcribing')}
      </p>
    )
  }
  if (s.kind === 'countdown') {
    return (
      <p className="assistant-voice-line assistant-voice-sending" role="status">
        <span>{t('app.assistant.voice.sending')}</span>
        <button type="button" className="btn-ghost small" onClick={voice.cancel}>
          {t('common.cancel')}
        </button>
        <span className="assistant-voice-bar" aria-hidden="true">
          {/* Keyed by its start so a second countdown restarts the bar. */}
          <i key={s.at} style={{ animationDuration: `${SEND_DELAY_MS}ms` }} />
        </span>
      </p>
    )
  }
  if (voice.status?.downloading) {
    return (
      <p className="assistant-voice-line" role="status">
        <span>
          {p
            ? p.phase === 'extract'
              ? t('companion.voice.extracting')
              : t('companion.voice.progress', { received: Math.round(p.received / 1e6), total: Math.round(p.total / 1e6) })
            : t('companion.voice.preparing')}
        </span>
        <button type="button" className="btn-ghost small" onClick={voice.cancelInstall}>
          {t('companion.voice.cancel')}
        </button>
      </p>
    )
  }
  if (s.notice) {
    return (
      <p className="assistant-voice-line assistant-voice-notice" role="status">
        <span>{t(noticeKey(s.notice, IS_DARWIN))}</span>
        {s.notice === 'needsModel' && (
          <button type="button" className="btn-ghost small" onClick={voice.install}>
            {t('companion.voice.download')}
          </button>
        )}
        <button type="button" className="btn-ghost small" aria-label={t('common.close')} onClick={voice.dismiss}>
          ×
        </button>
      </p>
    )
  }
  return null
}

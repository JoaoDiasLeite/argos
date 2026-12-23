import { useCallback, useEffect, useState } from 'react'
import { useLanguage, useT } from '../i18n'
import { formatFixed } from '../lib/number-format-pure'
import Hint from '../components/Hint'
import Toggle from '../components/Toggle'
import { useAssistantPrefs } from '../hooks/useLabs'
import { forgetAll } from '../lib/assistant-talk'
import { hasSystemVoice, speakTest, stopSpeakTest } from '../lib/assistant-speech'
import { useVoiceStatus } from '../companion/dictation'
import { displayAccelerator } from '../lib/platform'
import type { AssistantFact, AssistantPrefs, AssistantUsageResult } from '../types'

/** Argos's model, as a tier main resolves on Claude (ai-policy.ts). */
const MODEL_TIERS: readonly AssistantPrefs['model'][] = ['fast', 'balanced', 'app']

// What Argos keeps, and what it may spend (Settings, shown while developer mode and the assistant are
// on). Self-contained: it reads Argos's prefs, facts and tally itself, so the Settings
// screen only has to mount it. Later phases add their rows here.

/** A number field that commits on blur or Enter, clamped; reverts when it is not a number. */
function NumberRow({
  label,
  hint,
  value,
  min,
  max,
  step,
  sub,
  onCommit
}: {
  label: string
  hint?: string
  value: number
  min: number
  max: number
  step: number
  /** Stepped in under the row it depends on. */
  sub?: boolean
  onCommit: (n: number) => void
}) {
  const [draft, setDraft] = useState(String(value))
  useEffect(() => setDraft(String(value)), [value])
  const commit = () => {
    const n = Number(draft.replace(',', '.'))
    if (!draft.trim() || !Number.isFinite(n)) return setDraft(String(value))
    const clamped = Math.min(max, Math.max(min, n))
    setDraft(String(clamped))
    if (clamped !== value) onCommit(clamped)
  }
  return (
    <div className={`srow${sub ? ' sub' : ''}`}>
      <div className="srow-text">
        <span className="srow-label">
          {label}
          {hint && <Hint text={hint} />}
        </span>
      </div>
      <div className="srow-end">
        <input
          type="number"
          className="text-input assistant-number"
          value={draft}
          min={min}
          max={max}
          step={step}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => e.key === 'Enter' && commit()}
          aria-label={label}
        />
      </div>
    </div>
  )
}

/** The summon shortcut: an accelerator typed as text ("Ctrl+Alt+K"), saved on blur or Enter;
 *  empty is none. After its label, when one was asked for and none registered (another shortcut of
 *  the app or of another program holds it, or it is not one electron can read), says so. */
function ShortcutRow({ value, registered, onCommit }: { value: string; registered: string | null; onCommit: (s: string) => void }) {
  const t = useT()
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  const commit = () => {
    const next = draft.trim()
    setDraft(next)
    if (next !== value) onCommit(next)
  }
  // null: not read back yet, so nothing flashes before it is.
  const taken = !!value && registered === ''
  return (
    <div className="srow">
      <div className="srow-text">
        <span className="srow-label">
          {t('settings.assistant.shortcut.label')}
          {/* The row's state after the label; the full sentence is the tooltip. */}
          {taken && (
            <span className="srow-value warn" role="status" title={t('settings.assistant.shortcut.taken', { shortcut: displayAccelerator(value) })} aria-label={t('settings.assistant.shortcut.taken', { shortcut: displayAccelerator(value) })}>
              {t('settings.shortcut.notRegistered')}
            </span>
          )}
          <Hint text={t('settings.assistant.shortcut.hint')} />
        </span>
      </div>
      <div className="srow-end">
        <input
          type="text"
          className="text-input assistant-shortcut"
          value={draft}
          placeholder="Ctrl+Alt+K"
          maxLength={64}
          spellCheck={false}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => e.key === 'Enter' && commit()}
          aria-label={t('settings.assistant.shortcut.label')}
        />
      </div>
    </div>
  )
}

/** The dictation model's state under the "talk to Argos" switch, with its download. The
 *  companion's Settings Download button is off unless companion dictation is on, so Argos
 *  has its own; it is the same model and the same install. */
function VoiceModelRow() {
  const t = useT()
  const [status, refresh] = useVoiceStatus(true)
  const api = window.electronAPI.companion
  const value = ((): { text: string; state?: 'ok' | 'err'; error?: string } => {
    if (!status) return { text: t('settings.companion.voice.model.checking') }
    if (!status.platformSupported) return { text: t('settings.companion.voice.model.unsupported'), state: 'err' }
    if (status.modelSource === 'meeting-notes') return { text: t('settings.companion.voice.model.meetingNotes'), state: 'ok' }
    if (status.modelSource === 'argos') return { text: t('settings.companion.voice.model.ready'), state: 'ok' }
    if (status.error && !status.downloading)
      return { text: t('settings.companion.voice.model.missing'), error: t('settings.companion.voice.model.failed', { error: status.error }) }
    return { text: t('settings.companion.voice.model.missing') }
  })()
  const p = status?.downloading ? status.progress : null
  return (
    <div className="srow sub">
      <div className="srow-text">
        <span className="srow-label">
          {t('settings.assistant.voiceIn.model.label')}
          <span className={`srow-value${value.state ? ' ' + value.state : ''}`}>{value.text}</span>
        </span>
        {value.error && <span className="help settings-error settings-voice-model">{value.error}</span>}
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
          <button type="button" className="btn-ghost small" onClick={() => void api.voiceInstall().then(refresh)}>
            {t('settings.companion.voice.model.download')}
          </button>
        </div>
      ) : null}
    </div>
  )
}

/** The spoken-answers rows: the engine (the system voice; a local one is not built yet) and
 *  a test through the same voice choice. */
function VoiceOutRows({ engine, onEngine }: { engine: AssistantPrefs['voiceEngine']; onEngine: (e: AssistantPrefs['voiceEngine']) => void }) {
  const t = useT()
  const { language } = useLanguage()
  /** null until the system voices have been read. */
  const [voice, setVoice] = useState<boolean | null>(null)
  const [testing, setTesting] = useState(false)
  useEffect(() => {
    let cancelled = false
    void hasSystemVoice(language).then((ok) => !cancelled && setVoice(ok))
    return () => {
      cancelled = true
    }
  }, [language])
  // Leaving the screen cuts a test short.
  useEffect(() => stopSpeakTest, [])
  const test = async () => {
    setTesting(true)
    const r = await speakTest(t('settings.assistant.voiceOut.testSentence'), language)
    if (r === 'no-voice') setVoice(false)
    if (r !== 'cancelled') setTesting(false)
  }
  const noVoice = voice === false && engine === 'os'
  return (
    <>
      <div className="srow sub">
        <div className="srow-text">
          <span className="srow-label">
            {t('settings.assistant.voiceOut.engine.label')}
            <Hint text={t('settings.assistant.voiceOut.engine.hint')} />
          </span>
          {noVoice && (
            <span className="help settings-warn" role="status">
              {t('settings.assistant.voiceOut.noVoice', {
                lang: t(language === 'pt-PT' ? 'settings.assistant.voiceOut.lang.ptPT' : 'settings.assistant.voiceOut.lang.en')
              })}
            </span>
          )}
        </div>
        <div className="seg-control" role="radiogroup" aria-label={t('settings.assistant.voiceOut.engine.label')}>
          <button type="button" role="radio" aria-checked={engine === 'os'} className={engine === 'os' ? 'on' : ''} onClick={() => engine !== 'os' && onEngine('os')}>
            {t('settings.assistant.voiceOut.engine.os')}
          </button>
          {/* Not built: it would speak nothing. Shown so it is known to be coming. */}
          <button type="button" role="radio" aria-checked={engine === 'local'} className={engine === 'local' ? 'on' : ''} disabled>
            {t('settings.assistant.voiceOut.engine.local')}
          </button>
        </div>
      </div>
      <div className="srow sub">
        <div className="srow-text">
          <span className="srow-label">{t('settings.assistant.voiceOut.test')}</span>
        </div>
        <div className="srow-end">
          <button type="button" className="btn-ghost small" disabled={testing || engine !== 'os'} onClick={() => void test()}>
            {t('settings.assistant.voiceOut.test')}
          </button>
        </div>
      </div>
    </>
  )
}

export default function AssistantSettings() {
  const t = useT()
  const { locale } = useLanguage()
  const prefs = useAssistantPrefs()
  const [facts, setFacts] = useState<AssistantFact[]>([])
  const [usage, setUsage] = useState<AssistantUsageResult | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  /** The summon accelerator that registered, '' for none; null until read back. */
  const [registered, setRegistered] = useState<string | null>(null)

  const refresh = useCallback(() => {
    window.electronAPI
      .assistantFactsList()
      .then(setFacts)
      .catch(() => setFacts([]))
    window.electronAPI
      .assistantUsage(1)
      .then(setUsage)
      .catch(() => setUsage(null))
    // Main syncs the shortcut on every save before it answers: this is what took.
    window.electronAPI
      .assistantSummonShortcut()
      .then(setRegistered)
      .catch(() => setRegistered(''))
  }, [])
  useEffect(refresh, [refresh])

  if (!prefs) return null

  const patch = (p: Parameters<typeof window.electronAPI.setAssistantPrefs>[0]) => {
    void window.electronAPI.setAssistantPrefs(p).then(refresh, refresh)
  }
  const forget = async () => {
    setBusy(true)
    await forgetAll()
    setBusy(false)
    setConfirming(false)
    refresh()
  }
  const today = usage?.days.find((d) => d.day === usage.today.day)

  return (
    <>
      <div className="srow">
        <div className="srow-text">
          <span className="srow-label">
            {t('settings.assistant.save.label')}
            <Hint text={t('settings.assistant.save.hint', { n: prefs.retentionDays })} />
          </span>
        </div>
        <div className="srow-end">
          <Toggle
            checked={prefs.saveConversations}
            label={t('settings.assistant.save.label')}
            onChange={(on) => patch({ saveConversations: on })}
          />
        </div>
      </div>
      {prefs.saveConversations && (
        <NumberRow
          sub
          label={t('settings.assistant.retention.label')}
          value={prefs.retentionDays}
          min={1}
          max={365}
          step={1}
          onCommit={(n) => patch({ retentionDays: Math.round(n) })}
        />
      )}
      <div className="srow">
        <div className="srow-text">
          <span className="srow-label">{t('settings.assistant.model.label')}</span>
        </div>
        <div className="seg-control" role="radiogroup" aria-label={t('settings.assistant.model.label')}>
          {MODEL_TIERS.map((tier) => (
            <button
              key={tier}
              type="button"
              role="radio"
              aria-checked={prefs.model === tier}
              className={prefs.model === tier ? 'on' : ''}
              onClick={() => prefs.model !== tier && patch({ model: tier })}
            >
              {t(`settings.assistant.model.${tier}`)}
            </button>
          ))}
        </div>
      </div>
      <span className="help">{t('settings.assistant.model.hint')}</span>
      <NumberRow
        label={t('settings.assistant.budget.label')}
        hint={t('settings.assistant.budget.hint')}
        value={prefs.dailyBudgetUsd}
        min={0}
        max={100}
        step={0.5}
        onCommit={(n) => patch({ dailyBudgetUsd: n })}
      />
      {usage && (
        <div className="srow">
          <div className="srow-text">
            <span className="srow-label">
              {t('settings.assistant.spend.label')}
              <span className="srow-value">
                {t('settings.assistant.spend.value', { spent: formatFixed(usage.today.costUsd, locale, 2), n: today?.questions ?? 0 })}
              </span>
            </span>
          </div>
        </div>
      )}

      <ShortcutRow value={prefs.summonShortcut} registered={registered} onCommit={(s) => patch({ summonShortcut: s })} />
      <div className="srow">
        <div className="srow-text">
          <span className="srow-label">
            {t('settings.assistant.miniOrb.label')}
            <Hint text={t('settings.assistant.miniOrb.hint')} />
          </span>
        </div>
        <div className="srow-end">
          <Toggle checked={prefs.miniOrb} label={t('settings.assistant.miniOrb.label')} onChange={(on) => patch({ miniOrb: on })} />
        </div>
      </div>
      <div className="srow">
        <div className="srow-text">
          <span className="srow-label">
            {t('settings.assistant.morning.label')}
            <Hint text={t('settings.assistant.morning.hint')} />
          </span>
        </div>
        <div className="srow-end">
          <Toggle checked={prefs.morningLine} label={t('settings.assistant.morning.label')} onChange={(on) => patch({ morningLine: on })} />
        </div>
      </div>
      <div className="srow">
        <div className="srow-text">
          <span className="srow-label">
            {t('settings.assistant.proposals.label')}
            <Hint text={t('settings.assistant.proposals.hint')} />
          </span>
        </div>
        <div className="srow-end">
          <Toggle checked={prefs.proposals} label={t('settings.assistant.proposals.label')} onChange={(on) => patch({ proposals: on })} />
        </div>
      </div>
      <div className="srow">
        <div className="srow-text">
          <span className="srow-label">
            {t('settings.assistant.voiceIn.label')}
            <Hint text={t('settings.assistant.voiceIn.hint')} />
          </span>
        </div>
        <div className="srow-end">
          <Toggle checked={prefs.voiceIn} label={t('settings.assistant.voiceIn.label')} onChange={(on) => patch({ voiceIn: on })} />
        </div>
      </div>
      {prefs.voiceIn && <VoiceModelRow />}
      <div className="srow">
        <div className="srow-text">
          <span className="srow-label">
            {t('settings.assistant.voiceOut.label')}
            <Hint text={t('settings.assistant.voiceOut.hint')} />
          </span>
        </div>
        <div className="srow-end">
          <Toggle checked={prefs.voiceOut} label={t('settings.assistant.voiceOut.label')} onChange={(on) => patch({ voiceOut: on })} />
        </div>
      </div>
      {prefs.voiceOut && <VoiceOutRows engine={prefs.voiceEngine} onEngine={(e) => patch({ voiceEngine: e })} />}

      <div className="srow">
        <div className="srow-text">
          <span className="srow-label">{t('settings.assistant.facts.title')}</span>
          {facts.length === 0 && <span className="help">{t('settings.assistant.facts.empty')}</span>}
        </div>
      </div>
      {facts.map((f) => (
        <div key={f.id} className="srow sub">
          <div className="srow-text">
            <span className="srow-label">{f.text}</span>
          </div>
          <div className="srow-end">
            <button
              type="button"
              className="btn-ghost small"
              aria-label={t('settings.assistant.facts.deleteOne', { text: f.text })}
              onClick={() => void window.electronAPI.assistantFactsDelete(f.id).then(refresh, refresh)}
            >
              {t('settings.assistant.facts.delete')}
            </button>
          </div>
        </div>
      ))}

      <div className="srow">
        <div className="srow-text">
          <span className="srow-label">{confirming ? t('settings.assistant.forget.confirm') : t('settings.assistant.forget.label')}</span>
        </div>
        <div className="srow-end">
          {confirming ? (
            <>
              <button type="button" className="btn-ghost small" disabled={busy} onClick={() => setConfirming(false)}>
                {t('common.cancel')}
              </button>
              <button type="button" className="btn-ghost small danger" disabled={busy} onClick={() => void forget()}>
                {t('settings.assistant.forget.label')}
              </button>
            </>
          ) : (
            <button type="button" className="btn-ghost small danger" onClick={() => setConfirming(true)}>
              {t('settings.assistant.forget.label')}
            </button>
          )}
        </div>
      </div>
    </>
  )
}

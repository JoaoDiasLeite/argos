import { useCallback, useEffect, useState } from 'react'
import { useT } from '../i18n'
import { useAssistantPrefs } from '../hooks/useLabs'
import { forgetAll } from '../lib/assistant-talk'
import type { AssistantFact, AssistantPrefs, AssistantUsageResult } from '../types'

/** Argos's model, as a tier main resolves against the default model's provider. */
const MODEL_TIERS: readonly AssistantPrefs['model'][] = ['fast', 'balanced', 'app']

// What Argos keeps, and what it may spend (Settings, shown while labs and the assistant are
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
  onCommit
}: {
  label: string
  hint?: string
  value: number
  min: number
  max: number
  step: number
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
    <>
      <div className="srow">
        <div className="srow-text">
          <span className="srow-label">{label}</span>
        </div>
        <input
          type="number"
          className="text-input"
          style={{ width: 90 }}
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
      {hint && <span className="help">{hint}</span>}
    </>
  )
}

export default function AssistantSettings() {
  const t = useT()
  const prefs = useAssistantPrefs()
  const [facts, setFacts] = useState<AssistantFact[]>([])
  const [usage, setUsage] = useState<AssistantUsageResult | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(() => {
    window.electronAPI
      .assistantFactsList()
      .then(setFacts)
      .catch(() => setFacts([]))
    window.electronAPI
      .assistantUsage(1)
      .then(setUsage)
      .catch(() => setUsage(null))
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
          <span className="srow-label">{t('settings.assistant.save.label')}</span>
        </div>
        <label className="toggle-switch">
          <input
            type="checkbox"
            checked={prefs.saveConversations}
            onChange={(e) => patch({ saveConversations: e.target.checked })}
            aria-label={t('settings.assistant.save.label')}
          />
          <span className="toggle-track">
            <span className="toggle-thumb" />
          </span>
        </label>
      </div>
      <span className="help">{t('settings.assistant.save.hint', { n: prefs.retentionDays })}</span>
      {prefs.saveConversations && (
        <NumberRow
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
            <span className="srow-label">{t('settings.assistant.spend.label')}</span>
          </div>
          <span className="help">
            {t('settings.assistant.spend.value', { spent: usage.today.costUsd.toFixed(2), n: today?.questions ?? 0 })}
          </span>
        </div>
      )}

      <div className="srow">
        <div className="srow-text">
          <span className="srow-label">{t('settings.assistant.facts.title')}</span>
        </div>
      </div>
      {facts.length === 0 ? (
        <span className="help">{t('settings.assistant.facts.empty')}</span>
      ) : (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {facts.map((f) => (
            <li key={f.id} className="srow">
              <span className="srow-text">{f.text}</span>
              <button
                type="button"
                className="btn-ghost"
                onClick={() =>
                  void window.electronAPI
                    .assistantFactsDelete(f.id)
                    .then(refresh, refresh)
                }
              >
                {t('settings.assistant.facts.delete')}
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="srow">
        <div className="srow-text">
          <span className="srow-label">{confirming ? t('settings.assistant.forget.confirm') : t('settings.assistant.forget.label')}</span>
        </div>
        {confirming ? (
          <>
            <button type="button" className="btn-ghost" disabled={busy} onClick={() => setConfirming(false)}>
              {t('common.cancel')}
            </button>
            <button type="button" className="btn-primary" disabled={busy} onClick={() => void forget()}>
              {t('settings.assistant.forget.label')}
            </button>
          </>
        ) : (
          <button type="button" className="btn-ghost" onClick={() => setConfirming(true)}>
            {t('settings.assistant.forget.label')}
          </button>
        )}
      </div>
    </>
  )
}

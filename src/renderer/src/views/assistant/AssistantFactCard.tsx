import { useState, type FormEvent } from 'react'
import { useT } from '../../i18n'
import { FACT_MAX, clipFact } from '../../lib/assistant-fact-pure'

interface Props {
  /** The user's own words, from a "remember that …" question. */
  initial: string
  /** The card is done: saved, or dismissed. */
  onDone: () => void
}

/** "Remember this?": the text to keep, editable, and a Save that is the only way a fact is
 *  kept. No model is involved; nothing is saved without the click. */
export default function AssistantFactCard({ initial, onDone }: Props) {
  const t = useT()
  const [text, setText] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<'full' | 'failed' | null>(null)
  const clean = clipFact(text)

  const save = async (e: FormEvent) => {
    e.preventDefault()
    if (busy || !clean) return
    setBusy(true)
    setProblem(null)
    try {
      const res = await window.electronAPI.assistantFactsAdd(clean)
      if (res.ok) return onDone()
      setProblem(res.reason === 'full' ? 'full' : 'failed')
    } catch {
      setProblem('failed')
    }
    setBusy(false)
  }

  return (
    <form
      className="assistant-fact"
      aria-label={t('app.assistant.fact.card')}
      onSubmit={(e) => void save(e)}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return
        e.stopPropagation()
        onDone()
      }}
    >
      <p className="assistant-fact-title">
        {t('app.assistant.fact.card')} <span className="assistant-fact-hint">{t('app.assistant.fact.hint')}</span>
      </p>
      <div className="assistant-ask-row">
        <input
          type="text"
          className="text-input"
          value={text}
          onChange={(e) => setText(e.target.value)}
          aria-label={t('app.assistant.fact.edit')}
          maxLength={FACT_MAX}
          autoFocus
        />
        <button type="submit" className="btn-primary" disabled={busy || !clean}>
          {t('app.assistant.fact.save')}
        </button>
        <button type="button" className="btn-ghost" onClick={onDone}>
          {t('app.assistant.fact.dismiss')}
        </button>
      </div>
      {problem && (
        <p className="assistant-fact-problem" role="alert">
          {t(problem === 'full' ? 'app.assistant.fact.full' : 'app.assistant.fact.failed')}
        </p>
      )}
    </form>
  )
}

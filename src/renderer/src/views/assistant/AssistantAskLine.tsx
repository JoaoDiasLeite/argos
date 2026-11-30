import { useState, type FormEvent } from 'react'
import { useT } from '../../i18n'
import { askAssistant, pinExchange, stopAssistant, type PinnedExchange } from '../../lib/assistant-talk'
import { factIntent } from '../../lib/assistant-fact-pure'
import AssistantFactCard from './AssistantFactCard'

interface Props {
  /** The question asked, kept on screen above the line. */
  question: string | null | undefined
  asking: boolean
  /** A past exchange that goes with the next question. */
  pinned?: PinnedExchange | null
  /** The last question was refused for today's budget: offer to ask it anyway. */
  budgetRefused?: boolean
}

/** The question echoed and the line to ask Argos: always on screen. */
export default function AssistantAskLine({ question, asking, pinned, budgetRefused }: Props) {
  const t = useT()
  const [draft, setDraft] = useState('')
  // "Remember that …" asks nothing: it opens a card with the user's own words.
  const [fact, setFact] = useState<string | null>(null)
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (asking || !draft.trim()) return
    const kept = factIntent(draft)
    if (kept) setFact(kept)
    else void askAssistant(draft)
    setDraft('')
  }
  return (
    <div className="assistant-ask">
      {fact !== null && <AssistantFactCard key={fact} initial={fact} onDone={() => setFact(null)} />}
      {pinned && (
        <p className="assistant-pin" title={pinned.question}>
          <span className="assistant-pin-label">{t('app.assistant.history.pinned')}</span>
          <span className="assistant-pin-text">{pinned.question}</span>
          <button type="button" className="btn-ghost" onClick={() => pinExchange(null)} aria-label={t('app.assistant.history.unpin')}>
            ×
          </button>
        </p>
      )}
      <form onSubmit={submit}>
        {question && <p className="assistant-asked">{question}</p>}
        {budgetRefused && question && !asking && (
          <p className="assistant-anyway">
            <button type="button" className="btn-ghost" onClick={() => void askAssistant(question, { acknowledgeBudget: true })}>
              {t('app.assistant.ask.anyway')}
            </button>
          </p>
        )}
        <div className="assistant-ask-row">
          <input
            type="text"
            className="text-input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={t('app.assistant.ask.placeholder')}
            aria-label={t('app.assistant.ask.placeholder')}
            maxLength={1000}
            autoFocus
          />
          {asking ? (
            <button type="button" className="btn-ghost" onClick={stopAssistant}>
              {t('app.assistant.ask.stop')}
            </button>
          ) : (
            <button type="submit" className="btn-primary" disabled={!draft.trim()}>
              {t('app.assistant.ask.send')}
            </button>
          )}
        </div>
      </form>
    </div>
  )
}

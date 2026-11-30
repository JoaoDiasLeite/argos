import { useState, type FormEvent } from 'react'
import { useT } from '../../i18n'
import { askAssistant, stopAssistant } from '../../lib/assistant-talk'

interface Props {
  /** The question asked, kept on screen above the line. */
  question: string | null | undefined
  asking: boolean
}

/** The question echoed and the line to ask Argos: always on screen. */
export default function AssistantAskLine({ question, asking }: Props) {
  const t = useT()
  const [draft, setDraft] = useState('')
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (asking || !draft.trim()) return
    void askAssistant(draft)
    setDraft('')
  }
  return (
    <form className="assistant-ask" onSubmit={submit}>
      {question && <p className="assistant-asked">{question}</p>}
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
  )
}

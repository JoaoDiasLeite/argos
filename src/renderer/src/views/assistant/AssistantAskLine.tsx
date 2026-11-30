import { useRef, useState, type FormEvent } from 'react'
import { useT } from '../../i18n'
import { askAssistant, pinExchange, stopAssistant, type PinnedExchange } from '../../lib/assistant-talk'
import { factIntent } from '../../lib/assistant-fact-pure'
import AssistantFactCard from './AssistantFactCard'
import { AssistantMic, AssistantVoiceLine } from './AssistantMic'
import { useAssistantPrefs } from '../../hooks/useLabs'
import { useAssistantVoice } from '../../lib/assistant-voice'
import { isTalkKey, joinDraft } from '../../lib/assistant-voice-pure'

interface Props {
  /** The question asked, kept on screen above the line. */
  question: string | null | undefined
  asking: boolean
  /** A past exchange that goes with the next question. */
  pinned?: PinnedExchange | null
  /** The last question was refused for today's budget: offer to ask it anyway. */
  budgetRefused?: boolean
}

/** Puts the caret back on the line to ask, for what closes or vanishes under the focus. */
export function focusAskLine(): void {
  document.querySelector<HTMLInputElement>('input[data-assistant-ask]')?.focus()
}

/** The question echoed and the line to ask Argos: always on screen. */
export default function AssistantAskLine({ question, asking, pinned, budgetRefused }: Props) {
  const t = useT()
  const [draft, setDraft] = useState('')
  // The line as it stands, for the voice's send at the end of its countdown.
  const draftRef = useRef('')
  draftRef.current = draft
  const askingRef = useRef(asking)
  askingRef.current = asking
  const voiceOn = useAssistantPrefs()?.voiceIn === true
  // "Remember that …" asks nothing: it opens a card with the user's own words.
  const [fact, setFact] = useState<string | null>(null)
  const send = (text: string): void => {
    if (!text.trim()) return
    const kept = factIntent(text)
    if (kept) setFact(kept)
    else void askAssistant(text)
    draftRef.current = ''
    setDraft('')
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (asking) return
    send(draft)
  }
  // Push-to-talk: the transcript only fills the line, and is sent as typed text would be
  // once the moment to cancel has passed. It never reaches a card.
  const voice = useAssistantVoice({
    enabled: voiceOn,
    onText: (text) => {
      const next = joinDraft(draftRef.current, text)
      draftRef.current = next
      setDraft(next)
    },
    onSend: () => {
      if (!askingRef.current) send(draftRef.current)
    }
  })
  return (
    <div className="assistant-ask">
      {fact !== null && (
        <AssistantFactCard
          key={fact}
          initial={fact}
          onDone={() => {
            setFact(null)
            focusAskLine()
          }}
        />
      )}
      {pinned && (
        <p className="assistant-pin" title={pinned.question}>
          <span className="assistant-pin-label">{t('app.assistant.history.pinned')}</span>
          <span className="assistant-pin-text">{pinned.question}</span>
          <button type="button" className="btn-ghost" onClick={() => {
              pinExchange(null)
              focusAskLine()
            }}
            aria-label={t('app.assistant.history.unpin')}>
            ×
          </button>
        </p>
      )}
      <form onSubmit={submit}>
        {question && <p className="assistant-asked">{question}</p>}
        {budgetRefused && question && !asking && (
          <p className="assistant-anyway">
            <button type="button" className="btn-ghost" onClick={() => {
                void askAssistant(question, { acknowledgeBudget: true })
                focusAskLine()
              }}
            >
              {t('app.assistant.ask.anyway')}
            </button>
          </p>
        )}
        <div className="assistant-ask-row">
          <input
            type="text"
            className="text-input"
            value={draft}
            onChange={(e) => {
              voice.edit()
              setDraft(e.target.value)
            }}
            onKeyDown={(e) => {
              if (!voiceOn || asking || !isTalkKey(e)) return
              // Held in the line: talk while it is down. Never typed, and the repeat is ignored.
              e.preventDefault()
              if (!e.repeat) voice.press('key')
            }}
            placeholder={t('app.assistant.ask.placeholder')}
            aria-label={t('app.assistant.ask.placeholder')}
            maxLength={1000}
            data-assistant-ask=""
            autoFocus
          />
          {voiceOn && <AssistantMic voice={voice} disabled={asking} onReleased={focusAskLine} />}
          {asking ? (
            <button type="button" className="btn-ghost" onClick={() => {
                stopAssistant()
                focusAskLine()
              }}
            >
              {t('app.assistant.ask.stop')}
            </button>
          ) : (
            <button type="submit" className="btn-primary" disabled={!draft.trim()}>
              {t('app.assistant.ask.send')}
            </button>
          )}
        </div>
        {voiceOn && <AssistantVoiceLine voice={voice} />}
      </form>
    </div>
  )
}

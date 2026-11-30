import { useState } from 'react'
import { useLanguage, useT } from '../../i18n'
import { plural } from '../../../../shared/i18n'
import type { AssistantHistoryList, AssistantSavedTurn } from '../../types'
import { continueConversation, pinExchange } from '../../lib/assistant-talk'
import { groupHistory } from '../../lib/assistant-history-pure'
import { focusAskLine } from './AssistantAskLine'

/** The earlier conversations, collapsed under the line to ask: today, yesterday, earlier.
 *  One opens read-only; "Continue" makes it the conversation on screen, and an answer can be
 *  pinned to the next question. */
export default function AssistantHistory() {
  const t = useT()
  const { locale } = useLanguage()
  const [open, setOpen] = useState(false)
  const [list, setList] = useState<AssistantHistoryList | null>(null)
  const [viewing, setViewing] = useState<AssistantSavedTurn[] | null>(null)
  const [viewId, setViewId] = useState<string | null>(null)
  const [gone, setGone] = useState(false)

  const load = () => {
    window.electronAPI
      .assistantHistoryList()
      .then(setList)
      .catch(() => setList({ days: [] }))
  }
  const toggle = (next: boolean) => {
    setOpen(next)
    if (next) {
      setGone(false)
      load()
    } else {
      setViewing(null)
      setViewId(null)
    }
  }
  // Closed from inside the panel (Escape, or a choice that leaves it): the caret goes back to
  // the line to ask, since the control that had it is gone.
  const close = () => {
    toggle(false)
    focusAskLine()
  }
  const openOne = async (id: string) => {
    let turns: AssistantSavedTurn[] = []
    try {
      turns = await window.electronAPI.assistantHistoryGet(id)
    } catch {
      turns = []
    }
    if (!turns.length) {
      setGone(true)
      load()
      return
    }
    setGone(false)
    setViewing(turns)
    setViewId(id)
  }
  const goOn = async () => {
    if (viewId && (await continueConversation(viewId))) close()
    else {
      setViewing(null)
      setGone(true)
      load()
    }
  }

  const groups = list ? groupHistory(list, Date.now()) : []
  const time = (at: number) => new Date(at).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })

  return (
    <details
      className="assistant-history"
      open={open}
      onToggle={(e) => toggle(e.currentTarget.open)}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !open) return
        e.stopPropagation()
        close()
      }}
    >
      <summary>{t('app.assistant.history.title')}</summary>
      <div className="assistant-history-panel">
        {gone && <p className="assistant-history-empty">{t('app.assistant.history.gone')}</p>}
        {viewing ? (
          <>
            <div className="assistant-history-bar">
              <button type="button" className="btn-ghost" onClick={() => setViewing(null)}>
                {t('app.assistant.history.back')}
              </button>
              <button type="button" className="btn-primary" onClick={() => void goOn()}>
                {t('app.assistant.history.continue')}
              </button>
            </div>
            <ul className="assistant-history-turns">
              {viewing.map((turn) => (
                <li key={turn.id}>
                  <p className="assistant-history-q">
                    <time>{time(turn.at)}</time> {turn.question}
                  </p>
                  <p className="assistant-history-a">{turn.answer}</p>
                  <button
                    type="button"
                    className="btn-ghost"
                    onClick={() => {
                      pinExchange({ question: turn.question, answer: turn.answer })
                      close()
                    }}
                  >
                    {t('app.assistant.history.pin')}
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : list && !groups.length ? (
          !gone && <p className="assistant-history-empty">{t('app.assistant.history.empty')}</p>
        ) : (
          groups.map((g) => (
            <section key={g.key}>
              <h3>{t(`app.assistant.history.${g.key}`)}</h3>
              <ul>
                {g.conversations.map((c) => (
                  <li key={c.id}>
                    <button type="button" onClick={() => void openOne(c.id)}>
                      <time>{time(c.at)}</time>
                      <span>{c.first}</span>
                      <small>{plural(t, 'app.assistant.history.turns', c.turns)}</small>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
    </details>
  )
}

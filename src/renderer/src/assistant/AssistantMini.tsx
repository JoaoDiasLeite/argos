import { useEffect, useRef, useState } from 'react'
import { useLanguage, useT } from '../i18n'
import { formatUsd } from '../lib/number-format-pure'
import { continueConversation, useAssistantTalk } from '../lib/assistant-talk'
import { withTalk } from '../lib/assistant-orb-pure'
import { useAssistantSpeech } from '../lib/assistant-speech'
import { announcementFor } from '../lib/assistant-announce-pure'
import { captionFor } from '../lib/assistant-caption'
import AssistantCaption from '../views/assistant/AssistantCaption'
import AssistantCards from '../views/assistant/AssistantCard'
import AssistantAskLine from '../views/assistant/AssistantAskLine'
import { localDayStamp, summonState, todaysLatest } from './summon-pure'
import type { AssistantPresence } from '../types'
import '../views/AssistantView.css'
import './AssistantMini.css'

// The summon window (assistant.html#summon): Argos over whatever is on screen, brought up by
// its global shortcut. The caption and the line to ask, as in the view, and a dot for its
// state; no notices (they carry names) and no orb canvas. It asks through assistant:ask, so
// main keeps one question at a time across this window and the main one. Its conversation
// is its own store (this is another renderer), so on every show it picks up today's latest
// saved one, and a question here follows what was asked in the main window.

export default function AssistantMini() {
  const t = useT()
  const { locale } = useLanguage()
  const talk = useAssistantTalk()
  const asking = talk.phase === 'asking' || talk.phase === 'answering'
  // Spoken answers: stopped when the window loses focus or hides, as well as on a click or a key.
  useAssistantSpeech({ bargeOnBlur: true })
  const [presence, setPresence] = useState<AssistantPresence | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  // The latest talk for the focus handler, which is set up once.
  const talkRef = useRef(talk)
  talkRef.current = talk

  useEffect(() => {
    window.electronAPI
      .assistantPresence()
      .then((p) => p && setPresence(p))
      .catch(() => undefined)
    return window.electronAPI.onAssistantPresence(setPresence)
  }, [])

  useEffect(() => {
    const focusLine = () => rootRef.current?.querySelector<HTMLInputElement>('.assistant-ask-row input')?.focus()
    const pickUp = async () => {
      const now = talkRef.current
      if (now.phase === 'asking' || now.phase === 'answering') return
      const list = await window.electronAPI.assistantHistoryList().catch(() => null)
      const id = todaysLatest(list, localDayStamp(Date.now()))
      const after = talkRef.current
      if (!id || id === after.conversationId || after.phase === 'asking' || after.phase === 'answering') return
      await continueConversation(id)
    }
    // The window is hidden and shown again, not reloaded: each show focuses it, and that is
    // the cue to put the caret on the line and catch up on the conversation.
    const onFocus = () => {
      focusLine()
      void pickUp()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        window.electronAPI.assistantSummonHide()
      }
    }
    window.addEventListener('focus', onFocus)
    window.addEventListener('keydown', onKey)
    void pickUp()
    return () => {
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('keydown', onKey)
    }
  }, [])

  const now = Date.now()
  const view = withTalk({ state: 'idle', caption: { kind: 'none' } }, talk, now)
  const captionText =
    view.caption.kind === 'talk-error' && talk.error === 'budget' && talk.budget
      ? t('app.assistant.ask.budget', { spent: formatUsd(talk.budget.spentUsd, locale), budget: formatUsd(talk.budget.budgetUsd, locale) })
      : view.caption.kind === 'none'
        ? // The view's resting line speaks of the interventions, which this window does not
          // follow: nothing to say until something is asked.
          ''
        : captionFor(t, view.caption)
  const state = summonState(presence, talk.phase)
  const streaming = view.caption.kind === 'answer' && view.caption.streaming

  return (
    <div className="summon" ref={rootRef}>
      <header className="summon-head">
        <span className={`summon-dot ${state}`} aria-hidden="true" />
        <span className="summon-title">{t('app.assistant.summon.title')}</span>
        <span className={`summon-state ${state}`} role="status">
          {t(`app.assistant.state.${state}`)}
        </span>
        <span className="summon-spacer" />
        <button type="button" className="btn-ghost small" onClick={() => window.electronAPI.assistantOpenMain()}>
          {t('app.assistant.summon.openMain')}
        </button>
        <button
          type="button"
          className="btn-ghost small summon-close"
          aria-label={t('app.assistant.summon.close')}
          title={t('app.assistant.summon.close')}
          onClick={() => window.electronAPI.assistantSummonHide()}
        >
          ×
        </button>
      </header>
      <div className="summon-body">
        {/* The question above its answer, as in the main view's conversation. */}
        {talk.question && <p className="summon-asked">{talk.question}</p>}
        <AssistantCaption
          text={captionText}
          loud={view.caption.kind === 'answer'}
          streaming={streaming}
          announce={announcementFor(view.caption, captionText)}
        />
        {/* Main confirms the card and sends its intent to the main window (or, for a todo
            card, saves it itself); this window never holds it. */}
        <AssistantCards entries={talk.cards} onConfirm={(id, edit) => window.electronAPI.assistantProposalOpen(id, edit)} />
      </div>
      <AssistantAskLine
        question={talk.question}
        asking={asking}
        pinned={talk.pinned}
        budgetRefused={talk.phase === 'error' && talk.error === 'budget'}
      />
    </div>
  )
}

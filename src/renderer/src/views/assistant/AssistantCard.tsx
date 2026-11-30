import { useEffect, useState } from 'react'
import { useT } from '../../i18n'
import { cardEditFor, confirmKeyFor, draftOf, liveCards, nextExpiry, type CardEntry, type DraftFields } from '../../lib/assistant-cards'
import { markCardGone, removeCard } from '../../lib/assistant-talk'
import Select from '../../components/Select'
import type { AssistantCardEdit, AssistantProposalCard } from '../../types'
import { TODO_DUE_CHOICES, TODO_TITLE_MAX, isTodoDueChoice } from '../../../../shared/assistant-todo'
import { PLANNER_DAY_CHOICES, isPlannerDayChoice } from '../../../../shared/assistant-planner'
import { CHAT_PROMPT_MAX } from '../../../../shared/assistant-chat'
import './AssistantCard.css'

type T = ReturnType<typeof useT>

/** A card's sentence: main's key and params, the section, view or reminder time translated here. */
export function cardSentence(t: T, label: AssistantProposalCard['label']): string {
  switch (label.key) {
    case 'app.assistant.card.openSettings':
      return t(label.key, { section: t(`settings.section.${label.params.section}`) })
    case 'app.assistant.card.openView':
      return t(label.key, { view: t(`app.assistant.card.view.${label.params.view}`) })
    case 'app.assistant.card.todoAdd':
    case 'app.assistant.card.plannerTask':
      // The title is in the field under it, for the user to edit.
      return t(label.key)
    case 'app.assistant.card.sprintMove':
      return t(label.key, { name: label.params.name, to: label.params.to })
    case 'app.assistant.card.chatStart':
      // The prompt is in the field under it, whole, for the user to read and edit.
      return t(label.key, { name: label.params.name })
    case 'app.assistant.card.todoRemind':
      return t(label.key, { name: label.params.name, when: t(`app.assistant.card.remind.${label.params.offset}`) })
    default:
      return t(label.key, { name: label.params.name })
  }
}

/** A line the card adds under its sentence, in plain words: a diagnosis on a server marked
 *  production says so (read by main from the app's own flag, never from the model). */
export function cardWarning(t: T, label: AssistantProposalCard['label']): string | null {
  return label.key === 'app.assistant.card.diagnosis' && label.params.production === true ? t('app.assistant.card.production') : null
}

interface Props {
  entries: CardEntry[]
  /** Runs the card's click: asks main to confirm it (with `edit`, an add card's title and due
   *  as the user left them) and runs what comes back. True when it ran; false when main gave
   *  nothing (expired, used, switched off, or a todo it could not save). */
  onConfirm: (id: string, edit?: AssistantCardEdit) => Promise<boolean>
}

/**
 * What Argos proposed with its answer. Each card is a sentence and one button, apart from the
 * ask form: Enter or a spoken question never reach it, the button is never focused on its own
 * and has no shortcut. Only a click calls onConfirm. An add card (a todo, or a task for this
 * week's plan) also holds its title, in a field the user may edit (Enter there does nothing:
 * only the button adds it), and when it is due or which day it goes on. A start card (a new
 * chat) holds its first prompt whole, in a box the user may edit (no key there sends it:
 * only the button starts the chat, and nothing reaches a CLI before). A card goes when its
 * time is up, when it is dismissed, or with the next question (the store clears them).
 */
export default function AssistantCards({ entries, onConfirm }: Props) {
  const t = useT()
  const [now, setNow] = useState(() => Date.now())
  // One click at a time: a second press while main is answering must not spend the card.
  const [busy, setBusy] = useState(false)
  // What the user typed or picked on an add card, by card id; absent: as main proposed it.
  const [fields, setFields] = useState<Record<string, DraftFields>>({})
  // Look again when the nearest card runs out.
  useEffect(() => {
    const at = nextExpiry(entries, Date.now())
    if (at === null) return
    const id = setTimeout(() => setNow(Date.now()), Math.max(0, at - Date.now()) + 50)
    return () => clearTimeout(id)
  }, [entries, now])
  const shown = liveCards(entries, now)
  if (shown.length === 0) return null
  return (
    <ul className="assistant-cards" aria-label={t('app.assistant.card.list')}>
      {shown.map((e) => {
        const label = e.card.label
        const start = e.gone ? undefined : draftOf(e.card)
        const draft = start ? (fields[e.card.id] ?? start) : undefined
        const edit = cardEditFor(e.card, draft)
        const setDraft = (patch: { title: string } | { due: string } | { day: string } | { prompt: string }): void => {
          if (draft) setFields((prev) => ({ ...prev, [e.card.id]: { ...draft, ...patch } as DraftFields }))
        }
        // A Planner task's day, or a todo's due: the choices and their words.
        const planner = !!draft && 'day' in draft
        const warning = e.gone ? null : cardWarning(t, label)
        return (
          <li key={e.card.id} className={`assistant-card${e.gone ? ' gone' : ''}${draft ? ' has-fields' : ''}`}>
            <span className="assistant-card-text">
              {e.gone ? t('app.assistant.card.expired') : cardSentence(t, label)}
              {warning && <span className="assistant-card-warn">{warning}</span>}
            </span>
            {!e.gone && (
              <button
                type="button"
                className="btn-primary small assistant-card-go"
                // An add card whose title main would not save keeps its button off.
                disabled={busy || edit === null}
                onClick={() => {
                  if (edit === null) return
                  setBusy(true)
                  void onConfirm(e.card.id, edit)
                    .catch(() => false)
                    .then((ran) => (ran ? removeCard(e.card.id) : markCardGone(e.card.id)))
                    .finally(() => setBusy(false))
                }}
              >
                {t(confirmKeyFor(e.card.kind))}
              </button>
            )}
            <button
              type="button"
              className="btn-ghost small assistant-card-x"
              aria-label={t('app.assistant.card.dismiss')}
              title={t('app.assistant.card.dismiss')}
              onClick={() => {
                if (!e.gone) void window.electronAPI.assistantProposalDismiss(e.card.id).catch(() => undefined)
                removeCard(e.card.id)
              }}
            >
              ×
            </button>
            {draft && 'prompt' in draft && (
              <div className="assistant-card-fields">
                {/* No form and no key handler: Enter or Ctrl+Enter here starts nothing (Home's
                    start box sends on Ctrl+Enter; this box does not). Never focused on its own. */}
                <textarea
                  className="text-input textarea assistant-card-prompt"
                  aria-label={t('app.assistant.card.chatPrompt')}
                  placeholder={t('app.assistant.card.chatPromptEmpty')}
                  value={draft.prompt}
                  maxLength={CHAT_PROMPT_MAX}
                  rows={Math.min(8, Math.max(3, draft.prompt.split('\n').length + 1))}
                  disabled={busy}
                  onChange={(ev) => setDraft({ prompt: ev.target.value })}
                />
              </div>
            )}
            {draft && !('prompt' in draft) && (
              <div className="assistant-card-fields">
                {/* No form and no key handler: Enter here confirms nothing. Never focused on its own. */}
                <input
                  type="text"
                  className="text-input assistant-card-title"
                  aria-label={t(planner ? 'app.assistant.card.plannerTitle' : 'app.assistant.card.todoTitle')}
                  value={draft.title}
                  maxLength={TODO_TITLE_MAX}
                  disabled={busy}
                  onChange={(ev) => setDraft({ title: ev.target.value })}
                />
                {'day' in draft ? (
                  <Select
                    className="assistant-card-due"
                    aria-label={t('app.assistant.card.plannerDay')}
                    value={draft.day}
                    disabled={busy}
                    onChange={(ev) => {
                      if (isPlannerDayChoice(ev.target.value)) setDraft({ day: ev.target.value })
                    }}
                  >
                    {PLANNER_DAY_CHOICES.map((d) => (
                      <option key={d} value={d}>
                        {t(`app.assistant.card.day.${d}`)}
                      </option>
                    ))}
                  </Select>
                ) : (
                  <Select
                    className="assistant-card-due"
                    aria-label={t('app.assistant.card.todoDue')}
                    value={draft.due}
                    disabled={busy}
                    onChange={(ev) => {
                      if (isTodoDueChoice(ev.target.value)) setDraft({ due: ev.target.value })
                    }}
                  >
                    {TODO_DUE_CHOICES.map((d) => (
                      <option key={d} value={d}>
                        {t(`app.assistant.card.due.${d}`)}
                      </option>
                    ))}
                  </Select>
                )}
              </div>
            )}
          </li>
        )
      })}
    </ul>
  )
}

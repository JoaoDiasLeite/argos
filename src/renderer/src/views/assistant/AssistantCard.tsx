import { useEffect, useState } from 'react'
import { useT } from '../../i18n'
import { liveCards, nextExpiry, type CardEntry } from '../../lib/assistant-cards'
import { markCardGone, removeCard } from '../../lib/assistant-talk'
import type { AssistantProposalCard } from '../../types'
import './AssistantCard.css'

type T = ReturnType<typeof useT>

/** A card's sentence: main's key and params, the section or view translated here. */
export function cardSentence(t: T, label: AssistantProposalCard['label']): string {
  switch (label.key) {
    case 'app.assistant.card.openSettings':
      return t(label.key, { section: t(`settings.section.${label.params.section}`) })
    case 'app.assistant.card.openView':
      return t(label.key, { view: t(`app.assistant.card.view.${label.params.view}`) })
    default:
      return t(label.key, { name: label.params.name })
  }
}

interface Props {
  entries: CardEntry[]
  /** Runs the card's click: asks main to confirm it and runs what comes back. True when it
   *  ran; false when main gave nothing (expired, used, switched off). */
  onConfirm: (id: string) => Promise<boolean>
}

/**
 * What Argos proposed with its answer. Each card is a sentence and one button, apart from the
 * ask form: Enter or a spoken question never reach it, the button is never focused on its own
 * and has no shortcut. Only a click calls onConfirm. A card goes when its time is up, when it
 * is dismissed, or with the next question (the store clears them).
 */
export default function AssistantCards({ entries, onConfirm }: Props) {
  const t = useT()
  const [now, setNow] = useState(() => Date.now())
  // One click at a time: a second press while main is answering must not spend the card.
  const [busy, setBusy] = useState(false)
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
      {shown.map((e) => (
        <li key={e.card.id} className={`assistant-card${e.gone ? ' gone' : ''}`}>
          <span className="assistant-card-text">{e.gone ? t('app.assistant.card.expired') : cardSentence(t, e.card.label)}</span>
          {!e.gone && (
            <button
              type="button"
              className="btn-primary small assistant-card-go"
              disabled={busy}
              onClick={() => {
                setBusy(true)
                void onConfirm(e.card.id)
                  .catch(() => false)
                  .then((ran) => (ran ? removeCard(e.card.id) : markCardGone(e.card.id)))
                  .finally(() => setBusy(false))
              }}
            >
              {t('app.assistant.card.confirm')}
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
        </li>
      ))}
    </ul>
  )
}

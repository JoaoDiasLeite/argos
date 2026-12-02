import { useT } from '../../i18n'
import { plural } from '../../../../shared/i18n'
import type { AssistantGlance } from '../../types'
import type { SuggestKey } from '../../lib/assistant-suggest-pure'
import { askAssistant } from '../../lib/assistant-talk'
import { focusAskLine } from './AssistantAskLine'

interface Props {
  glance: AssistantGlance | null
  asking: boolean
}

type Row = { id: 'waiting' | 'running' | 'ended' | 'due'; n: number; ask: SuggestKey }

/** The day at a glance, beside the conversation: four counts from main, no names. A count
 *  that is not zero is a button that asks the fixed question about it, as its chip would;
 *  it starts nothing else. */
export default function AssistantToday({ glance, asking }: Props) {
  const t = useT()
  if (!glance) return null
  const rows: Row[] = [
    { id: 'waiting', n: glance.waiting, ask: 'waiting' },
    { id: 'running', n: glance.running, ask: 'running' },
    { id: 'ended', n: glance.endedOvernight, ask: 'lastEnded' },
    { id: 'due', n: glance.dueToday, ask: 'due' }
  ]
  return (
    <section className="assistant-today" aria-labelledby="assistant-today-title">
      <h2 id="assistant-today-title">{t('app.assistant.today.title')}</h2>
      <ul>
        {rows.map((r) => (
          <li key={r.id}>
            <button
              type="button"
              className={`assistant-tile${r.id === 'waiting' && r.n > 0 ? ' needs' : ''}`}
              disabled={asking || r.n === 0}
              onClick={() => {
                void askAssistant(t(`app.assistant.suggest.${r.ask}`))
                focusAskLine()
              }}
            >
              <b>{r.n}</b>
              <span>{plural(t, `app.assistant.today.${r.id}`, r.n)}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

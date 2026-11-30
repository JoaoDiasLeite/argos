import { useT } from '../../i18n'
import type { AssistantGlance } from '../../types'
import { suggest } from '../../lib/assistant-suggest-pure'
import { askAssistant } from '../../lib/assistant-talk'

interface Props {
  glance: AssistantGlance | null
  asking: boolean
}

/** Suggested questions under the line to ask: fixed rules over the day's counts, fixed text.
 *  A click asks the question as if it were typed. */
export default function AssistantChips({ glance, asking }: Props) {
  const t = useT()
  if (!glance) return null
  const keys = suggest(glance)
  return (
    <div className="assistant-chips" role="group" aria-label={t('app.assistant.suggest.label')}>
      {keys.map((k) => {
        const question = t(`app.assistant.suggest.${k}`)
        return (
          <button key={k} type="button" className="assistant-chip" disabled={asking} onClick={() => void askAssistant(question)}>
            {question}
          </button>
        )
      })}
    </div>
  )
}

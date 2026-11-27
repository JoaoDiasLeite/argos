import { useEffect, useState } from 'react'
import { useT } from '../i18n'
import { plural } from '../../../shared/i18n'
import AssistantOrb from '../components/AssistantOrb'
import { useOpsEvents } from '../hooks/useOpsEvents'
import { orbView, type OrbCaption, type OrbPending } from '../lib/assistant-orb-pure'
import './AssistantView.css'

// The assistant orb (labs, and its own switch in Settings, About): a face for the ops agent.
// It follows one running intervention (App picks it: one waiting on you first) and shows
// what it is doing: resting, thinking, running a command, waiting on you, or saying its
// latest note. Approvals are still answered in the usual prompt; this only shows them.

interface Props {
  /** The intervention followed (its ops terminal id), or null when none runs. */
  focusId: string | null
  /** The intervention last followed, kept once it ends so the orb can say how it went. */
  lastId: string | null
  /** What the followed intervention waits on, if it waits on the operator. */
  waiting: OrbPending | null
  /** The followed intervention's terminal is producing output (the CLI is in a turn). */
  working: boolean
  runningCount: number
  /** Opens the followed intervention's workspace. */
  onOpen?: () => void
}

/** Types `text` out, a character every 35 ms, restarting when it changes. */
function useTypewriter(text: string, on: boolean): string {
  const [n, setN] = useState(on ? 0 : text.length)
  useEffect(() => {
    if (!on) {
      setN(text.length)
      return
    }
    setN(0)
    const id = setInterval(() => {
      setN((prev) => {
        if (prev >= text.length) {
          clearInterval(id)
          return prev
        }
        return prev + 1
      })
    }, 35)
    return () => clearInterval(id)
  }, [text, on])
  return text.slice(0, n)
}

export default function AssistantView({ focusId, lastId, waiting, working, runningCount, onOpen }: Props) {
  const t = useT()
  const { events } = useOpsEvents(focusId ?? lastId ?? undefined)
  const running = focusId !== null

  // A note is "spoken" for a while after it lands, so the fold needs the clock while a run goes.
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!running) return
    const id = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(id)
  }, [running])

  const view = orbView({ running, working, waiting, events, now })
  const captionText = captionFor(t, view.caption)
  const speaking = view.caption.kind === 'note' && view.caption.fresh
  const typed = useTypewriter(captionText, speaking)
  const quiet = view.caption.kind !== 'note' || !view.caption.fresh

  return (
    <div className="view assistant">
      <p className={`assistant-status ${view.state}`} role="status">
        {t(view.caption.kind === 'ready' ? 'app.assistant.state.ready' : `app.assistant.state.${view.state}`)}
        {runningCount > 1 && <span className="assistant-count">{plural(t, 'app.assistant.more', runningCount - 1)}</span>}
      </p>
      <AssistantOrb state={view.state} />
      <p className={`assistant-caption${quiet ? ' quiet' : ''}`}>{speaking ? typed : captionText}</p>
      <div className="assistant-actions">
        {running && onOpen && (
          <button type="button" className="btn-ghost" onClick={onOpen}>
            {t('app.assistant.open')}
          </button>
        )}
      </div>
    </div>
  )
}

function captionFor(t: ReturnType<typeof useT>, c: OrbCaption): string {
  switch (c.kind) {
    case 'none':
      return t('app.assistant.caption.idle')
    case 'ended': {
      const how = t(`app.assistant.caption.ended.${c.outcome}`)
      return c.text ? `${how} ${c.text}` : how
    }
    case 'thinking':
      return t('app.assistant.caption.thinking')
    case 'ready':
      return c.text ?? t('app.assistant.caption.ready')
    case 'waiting':
      if (!c.text) return t('app.assistant.caption.waitingPlan')
      if (c.ask) return c.host ? t('app.assistant.caption.askOn', { cmd: c.text, host: c.host }) : t('app.assistant.caption.ask', { cmd: c.text })
      return c.host ? t('app.assistant.caption.waitingOn', { cmd: c.text, host: c.host }) : t('app.assistant.caption.waiting', { cmd: c.text })
    case 'call':
      return c.host ? t('app.assistant.caption.callOn', { cmd: c.text, host: c.host }) : t('app.assistant.caption.call', { cmd: c.text })
    case 'note':
      return c.text
  }
}

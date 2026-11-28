import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useT } from '../i18n'
import { plural } from '../../../shared/i18n'
import AssistantOrb from '../components/AssistantOrb'
import { useOpsEvents } from '../hooks/useOpsEvents'
import { orbView, withTalk, type OrbCaption, type OrbPending } from '../lib/assistant-orb-pure'
import { askAssistant, stopAssistant, useAssistantTalk } from '../lib/assistant-talk'
import './AssistantView.css'

// Argos, the assistant (labs, and its own switch in Settings, About).
//
// The orb follows one running intervention (App picks it: one waiting on you first) and
// shows what it is doing: resting, thinking, running a command, waiting on you, or saying
// its latest note. Under it, a line to ask Argos something: it answers from a snapshot of
// the app's state and can act on nothing, so approvals are still answered in the
// intervention's workspace.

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

/** How fast an answer is revealed, in characters a second. */
const REVEAL_CPS = 80

/**
 * `text` revealed a little at a time, for an answer. Unlike the typewriter it keeps its
 * place while the text grows (a streamed answer) and starts over only for a new one. It
 * goes by the clock, not by counting ticks: a window in the background has its timers
 * slowed to one a second, and the answer must not crawl there or be half-said on return.
 */
function useReveal(text: string): string {
  const [n, setN] = useState(text.length)
  // Where the reveal stood, and when, the last time the text changed.
  const from = useRef({ text, n: text.length, at: 0 })
  useEffect(() => {
    const prev = from.current
    if (text === prev.text) return
    const grows = !!prev.text && text.startsWith(prev.text)
    from.current = { text, n: grows ? Math.min(n, text.length) : 0, at: Date.now() }
    if (!grows) setN(0)
    // `n` is read as it stands when the text changes; it is not what triggers this.
  }, [text])
  useEffect(() => {
    if (n >= text.length) return
    const id = setTimeout(() => {
      const { n: base, at } = from.current
      setN(Math.min(text.length, Math.max(n + 1, base + Math.floor(((Date.now() - at) / 1000) * REVEAL_CPS))))
    }, 25)
    return () => clearTimeout(id)
  }, [n, text])
  return text.slice(0, Math.min(n, text.length))
}

export default function AssistantView({ focusId, lastId, waiting, working, runningCount, onOpen }: Props) {
  const t = useT()
  const { events } = useOpsEvents(focusId ?? lastId ?? undefined)
  const running = focusId !== null

  const talk = useAssistantTalk()
  const asking = talk.phase === 'asking' || talk.phase === 'answering'

  // A note is "spoken" for a while after it lands, and a finished answer holds the caption
  // for a while, so the fold needs the clock while a run goes or a conversation is recent.
  const [now, setNow] = useState(() => Date.now())
  const ticking = running || talk.phase !== 'idle'
  useEffect(() => {
    if (!ticking) return
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(id)
  }, [ticking])

  const view = withTalk(orbView({ running, working, waiting, events, now }), talk, now)
  const captionText = captionFor(t, view.caption)
  const speaking = view.caption.kind === 'note' && view.caption.fresh
  // Only a note is typed out: an answer already arrives a piece at a time.
  const typed = useTypewriter(speaking ? captionText : '', speaking)
  const answer = view.caption.kind === 'answer' ? view.caption.text : ''
  const revealed = useReveal(answer)
  const streaming = view.caption.kind === 'answer' && revealed.length < answer.length
  const loud = speaking || view.caption.kind === 'answer'

  // A long answer scrolls inside the caption: follow its end while it streams.
  const captionRef = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (streaming && captionRef.current) captionRef.current.scrollTop = captionRef.current.scrollHeight
  }, [streaming, revealed])

  const [draft, setDraft] = useState('')
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (asking || !draft.trim()) return
    void askAssistant(draft)
    setDraft('')
  }

  return (
    <div className="view assistant">
      <p className={`assistant-status ${view.state}`} role="status">
        {t(view.ready && view.state === 'idle' ? 'app.assistant.state.ready' : `app.assistant.state.${view.state}`)}
        {runningCount > 1 && <span className="assistant-count">{plural(t, 'app.assistant.more', runningCount - 1)}</span>}
      </p>
      <AssistantOrb state={view.state} />
      <p ref={captionRef} className={`assistant-caption${loud ? '' : ' quiet'}`}>
        {speaking ? typed : view.caption.kind === 'answer' ? revealed : captionText}
      </p>
      <div className="assistant-actions">
        {running && onOpen && (
          <button type="button" className="btn-ghost" onClick={onOpen}>
            {t('app.assistant.open')}
          </button>
        )}
      </div>
      <form className="assistant-ask" onSubmit={submit}>
        {talk.question && <p className="assistant-asked">{talk.question}</p>}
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

function captionFor(t: ReturnType<typeof useT>, c: OrbCaption): string {
  switch (c.kind) {
    case 'none':
      return t('app.assistant.caption.idle')
    case 'asking':
      switch (c.lookup) {
        case undefined:
          return t('app.assistant.caption.asking')
        case 'intervention_details':
          return t('app.assistant.lookup.intervention')
        case 'week_plan':
          return t('app.assistant.lookup.week')
        case 'sprints':
          return t('app.assistant.lookup.sprints')
        case 'plan_usage':
          return t('app.assistant.lookup.usage')
        default:
          return t('app.assistant.lookup.other')
      }
    case 'answer':
      return c.text
    case 'talk-error':
      return t(
        c.reason === 'timeout'
          ? 'app.assistant.ask.timeout'
          : c.reason === 'labs-off'
            ? 'app.assistant.ask.off'
            : c.reason === 'busy'
              ? 'app.assistant.ask.busy'
              : 'app.assistant.ask.failed'
      )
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

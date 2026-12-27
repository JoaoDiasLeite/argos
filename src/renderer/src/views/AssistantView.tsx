import { useEffect, useRef, useState } from 'react'
import { useLanguage, useT } from '../i18n'
import { formatUsd } from '../lib/number-format-pure'
import { plural } from '../../../shared/i18n'
import AssistantOrb from '../components/AssistantOrb'
import { useOpsEvents } from '../hooks/useOpsEvents'
import { orbView, speakMs, withNotice, withTalk, type OrbPending } from '../lib/assistant-orb-pure'
import type { Notice } from '../lib/assistant-notices-pure'
import { sayUnseenNotices, useAssistantNotices } from '../lib/assistant-notices'
import { newConversation, useAssistantTalk } from '../lib/assistant-talk'
import { announcementFor } from '../lib/assistant-announce-pure'
import { askErrorKey, captionFor, noticeText, useTypewriter } from '../lib/assistant-caption'
import { showsOwnLine, transcriptTail, wasAtEnd } from '../lib/assistant-transcript-pure'
import { useAssistantPrefs } from '../hooks/useLabs'
import { useAssistantGlance } from '../lib/assistant-glance'
import { lastMorningSaid, markMorningSaid, morningDue, morningLine } from '../lib/assistant-morning-pure'
import { shortModel } from '../lib/model-id'
import { useAssistantSpeaking, useAssistantSpeech } from '../lib/assistant-speech'
import { useAssistantVoicePhase } from '../lib/assistant-voice'
import AssistantChips from './assistant/AssistantChips'
import AssistantToday from './assistant/AssistantToday'
import AssistantCards from './assistant/AssistantCard'
import AssistantAskLine from './assistant/AssistantAskLine'
import AssistantHistory from './assistant/AssistantHistory'
import AssistantNoticeList from './assistant/AssistantNoticeList'
import './AssistantView.css'

// Argos, the assistant (labs, and its own switch in Settings, About).
//
// Two columns. Beside the orb: the day at a glance (what waits, runs, ended overnight and is
// due), what Argos said unasked, and the earlier conversations. Then the conversation itself,
// every exchange listed, with the line to ask under it.
//
// The orb follows one running intervention (App picks it: one waiting on you first) and
// shows what it is doing: resting, thinking, running a command, waiting on you, or saying
// its latest note. Argos answers from a snapshot of the app's state and can act on nothing,
// so approvals are still answered in the intervention's workspace. It also says, unasked,
// what happened elsewhere in the app (a chat or another intervention now waits on you, or
// ended), and keeps the last few listed.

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
  /** What opens the chat or intervention a notice is about, if it is still there. */
  openNotice?: (n: Notice) => (() => void) | undefined
  /** Runs a confirmed proposal card's intent: what the app's own controls run. */
  onIntent?: (intent: unknown) => void | Promise<void>
}

/** How many notices are said in full, and how many stay listed beside the conversation. */
const NOTICES_SAID = 3
const NOTICES_LISTED = 3
/** How often the day's counts are read again while the view is looked at. */
const GLANCE_EVERY_MS = 30_000

export default function AssistantView({ focusId, lastId, waiting, working, runningCount, onOpen, openNotice, onIntent }: Props) {
  const t = useT()
  const { locale } = useLanguage()
  const { events } = useOpsEvents(focusId ?? lastId ?? undefined)
  const running = focusId !== null

  const talk = useAssistantTalk()
  const asking = talk.phase === 'asking' || talk.phase === 'answering'

  // A note is "spoken" for a while after it lands, and a finished answer holds the orb
  // for a while, so the fold needs the clock while a run goes or a conversation is recent.
  const [now, setNow] = useState(() => Date.now())

  // What Argos tells unasked. A notice counts as seen, and is said, only when this view is
  // really being looked at: open, in a window that is not hidden.
  const notices = useAssistantNotices()
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible')
  useEffect(() => {
    const on = () => setVisible(document.visibilityState === 'visible')
    document.addEventListener('visibilitychange', on)
    return () => document.removeEventListener('visibilitychange', on)
  }, [])
  useEffect(() => {
    if (visible) sayUnseenNotices()
  }, [visible, notices.list])
  // The day's counts stay on screen, so they are read again as things move: after an
  // answer, after a notice, and every half minute while the view is looked at.
  const prefs = useAssistantPrefs()
  const [beat, setBeat] = useState(0)
  useEffect(() => {
    if (!visible) return
    const id = setInterval(() => setBeat((n) => n + 1), GLANCE_EVERY_MS)
    return () => clearInterval(id)
  }, [visible])
  const glance = useAssistantGlance(`${talk.turns.length}:${notices.list.length}:${beat}`)
  // What Argos cost today, estimated, from its own tally.
  const [spentUsd, setSpentUsd] = useState<number | null>(null)
  useEffect(() => {
    let live = true
    window.electronAPI
      .assistantUsage(1)
      .then((u) => {
        if (live) setSpentUsd(u.today.costUsd)
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [talk.turns.length])
  // The day's first line: fixed text from the day's counts, once per local day per viewer,
  // when the setting is on and the view is looked at. Said as a notice is: no model runs.
  const [morning, setMorning] = useState<{ text: string; at: number } | null>(null)
  const morningOn = prefs?.morningLine === true
  useEffect(() => {
    if (!visible || !morningOn || !glance || !morningDue(glance.day, lastMorningSaid())) return
    markMorningSaid(glance.day)
    const text = morningLine(glance)
      .map((p) => (p.n === undefined ? t(p.key) : plural(t, p.key, p.n)))
      .join(' ')
    setMorning({ text, at: Date.now() })
  }, [visible, morningOn, glance, t])
  const noticeSaid = notices.said
    ? {
        text: [
          ...notices.said.notices.slice(-NOTICES_SAID).map((n) => noticeText(t, n)),
          ...(notices.said.notices.length > NOTICES_SAID
            ? [plural(t, 'app.assistant.notice.more', notices.said.notices.length - NOTICES_SAID)]
            : [])
        ].join(' '),
        at: notices.said.at
      }
    : null
  const said = noticeSaid && (!morning || noticeSaid.at >= morning.at) ? noticeSaid : morning
  // `now` may be stale while nothing ticks; a notice newer than it is fresh all the same.
  const noticeFresh = said !== null && now - said.at < speakMs(said.text)
  const ticking = running || talk.phase !== 'idle' || noticeFresh
  useEffect(() => {
    if (!ticking) return
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(id)
  }, [ticking])

  // Argos speaks, or the user talks to it, in this window: the orb follows.
  useAssistantSpeech()
  const voicePhase = useAssistantVoicePhase()
  const spoken = useAssistantSpeaking()
  const view = withNotice(withTalk(orbView({ running, working, waiting, events, now }), talk, now), talk, said, now)
  const orbState = voicePhase === 'recording' ? 'listen' : voicePhase === 'transcribing' ? 'think' : spoken ? 'speak' : view.state
  // Why a question failed: its own line in the list, for as long as the question is there.
  const errorText =
    talk.error === 'budget' && talk.budget
      ? t('app.assistant.ask.budget', { spent: formatUsd(talk.budget.spentUsd, locale), budget: formatUsd(talk.budget.budgetUsd, locale) })
      : t(askErrorKey(talk.error ?? 'error'))
  const captionText = view.caption.kind === 'talk-error' ? errorText : captionFor(t, view.caption)
  const speaking = (view.caption.kind === 'note' && view.caption.fresh) || view.caption.kind === 'notice'
  // Only a note is typed out: an answer already arrives a piece at a time.
  const typed = useTypewriter(speaking ? captionText : '', speaking)

  // The conversation: every finished exchange, then what is not one yet (a question on its
  // way, an answer cut short, a question that failed), then Argos's own line when it has one.
  const tail = transcriptTail(talk)
  const ownLine = showsOwnLine(view.caption, tail, talk.turns.length)
  const ownText = ownLine ? (speaking ? typed : captionText) : ''
  const you = t('app.assistant.history.you')
  const argos = t('app.assistant.summon.title')
  const who = (name: string, at?: number) =>
    at ? `${name} · ${new Date(at).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}` : name
  // The list follows its end: a new exchange, an answer streaming in, a line Argos says.
  const listRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = listRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [talk.turns.length, talk.text, talk.phase, talk.cards.length, ownText])
  // A resize (the window, or the foot growing under the list) moves the end away without a
  // scroll event. If the list was at its end it stays there; one the user scrolled up is left.
  // `atEnd` is read at each scroll, so it is what it was before the resize.
  useEffect(() => {
    const el = listRef.current
    if (!el) return
    let atEnd = wasAtEnd(el)
    const onScroll = () => {
      atEnd = wasAtEnd(el)
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    const ro = new ResizeObserver(() => {
      if (atEnd) el.scrollTop = el.scrollHeight
    })
    ro.observe(el)
    if (el.firstElementChild) ro.observe(el.firstElementChild)
    return () => {
      el.removeEventListener('scroll', onScroll)
      ro.disconnect()
    }
  }, [])

  // The last few, newest first: what was said does not stay in the conversation.
  const listed = notices.list.slice(-NOTICES_LISTED).reverse()

  return (
    <div className="view assistant">
      <aside className="assistant-side" aria-label={t('app.assistant.today.label')}>
        <div className="assistant-presence">
          <AssistantOrb state={orbState} />
          <div className="assistant-who">
            <span className="assistant-name">{argos}</span>
            <p className={`assistant-status ${orbState}`} role="status">
              {t(view.ready && orbState === 'idle' ? 'app.assistant.state.ready' : `app.assistant.state.${orbState}`)}
            </p>
            {runningCount > 1 && <span className="assistant-count">{plural(t, 'app.assistant.more', runningCount - 1)}</span>}
          </div>
        </div>
        <AssistantToday glance={glance} asking={asking} />
        {running && onOpen && (
          <button type="button" className="btn-ghost assistant-open" onClick={onOpen}>
            {t('app.assistant.open')}
          </button>
        )}
        <AssistantNoticeList notices={listed} openNotice={openNotice} />
        <div className="assistant-side-gap" />
        <AssistantHistory />
        {glance && spentUsd !== null && (
          <p className="assistant-spent">{plural(t, 'app.assistant.today.spent', glance.askedToday, { cost: formatUsd(spentUsd, locale) })}</p>
        )}
      </aside>

      <div className="assistant-main">
        <div className="assistant-talk" ref={listRef} role="region" aria-label={t('app.assistant.talk.label')} tabIndex={0}>
          <div className="assistant-turns">
            {talk.turns.map((turn, i) => (
              <div key={i} className={`assistant-turn ${turn.role}`}>
                <span className="assistant-turn-who">{who(turn.role === 'user' ? you : argos, turn.at)}</span>
                <p>{turn.text}</p>
                {turn.role === 'assistant' && turn.cost && turn.cost.costUsd > 0 && (
                  <span className="assistant-turn-note">
                    {t('app.assistant.cost', { model: shortModel(turn.cost.model), cost: formatUsd(turn.cost.costUsd, locale, 3) })}
                  </span>
                )}
              </div>
            ))}
            {tail !== 'none' && talk.question && (
              <div className="assistant-turn user">
                <span className="assistant-turn-who">{who(you, tail === 'flight' ? talk.at : undefined)}</span>
                <p>{talk.question}</p>
              </div>
            )}
            {tail === 'flight' && (
              <div className={`assistant-turn assistant${talk.phase === 'asking' ? ' quiet' : ''}`}>
                <span className="assistant-turn-who">{argos}</span>
                <p>{talk.phase === 'answering' ? talk.text : captionText}</p>
              </div>
            )}
            {tail === 'cut' && (
              <div className="assistant-turn assistant">
                <span className="assistant-turn-who">{argos}</span>
                <p>{talk.text}</p>
                <span className="assistant-turn-note">{t('app.assistant.ask.stopped')}</span>
              </div>
            )}
            {tail === 'error' && (
              <div className="assistant-turn assistant failed">
                <span className="assistant-turn-who">{argos}</span>
                <p>{errorText}</p>
              </div>
            )}
            {ownLine && (
              <div className={`assistant-turn assistant${speaking ? '' : ' quiet'}`}>
                <span className="assistant-turn-who">{argos}</span>
                <p>{ownText}</p>
              </div>
            )}
            <AssistantCards
              entries={talk.cards}
              onConfirm={async (id, edit) => {
                // The click is the only way in: main hands the intent back once, and only a
                // non-null one runs. A todo card main ran itself ('applied'): nothing to go to.
                const intent = await window.electronAPI.assistantProposalConfirm(id, edit)
                if (!intent) return false
                if (intent.kind !== 'applied') await onIntent?.(intent)
                return true
              }}
            />
          </div>
        </div>
        {/* What Argos says, for a screen reader: once it is settled, never while it moves. */}
        <p className="assistant-sr-only" aria-live="polite" aria-atomic="true">
          {announcementFor(view.caption, captionText)}
        </p>
        <div className="assistant-foot">
          <div className="assistant-foot-row">
            <AssistantChips glance={glance} asking={asking} />
            {!asking && (talk.turns.length > 0 || talk.conversationId) && (
              <button type="button" className="btn-ghost assistant-new" onClick={newConversation}>
                {t('app.assistant.history.new')}
              </button>
            )}
          </div>
          <AssistantAskLine
            question={talk.question}
            asking={asking}
            pinned={talk.pinned}
            budgetRefused={talk.phase === 'error' && talk.error === 'budget'}
          />
        </div>
      </div>
    </div>
  )
}

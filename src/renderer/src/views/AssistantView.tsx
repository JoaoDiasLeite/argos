import { useEffect, useState } from 'react'
import { useT } from '../i18n'
import { plural } from '../../../shared/i18n'
import AssistantOrb from '../components/AssistantOrb'
import { useOpsEvents } from '../hooks/useOpsEvents'
import { orbView, speakMs, withNotice, withTalk, type OrbPending } from '../lib/assistant-orb-pure'
import type { Notice } from '../lib/assistant-notices-pure'
import { sayUnseenNotices, useAssistantNotices } from '../lib/assistant-notices'
import { newConversation, useAssistantTalk } from '../lib/assistant-talk'
import { announcementFor } from '../lib/assistant-announce-pure'
import { captionFor, noticeText, useTypewriter } from '../lib/assistant-caption'
import { useAssistantPrefs } from '../hooks/useLabs'
import { useAssistantGlance } from '../lib/assistant-glance'
import { lastMorningSaid, markMorningSaid, morningDue, morningLine } from '../lib/assistant-morning-pure'
import { shortModel } from '../lib/model-id'
import { useAssistantSpeaking, useAssistantSpeech } from '../lib/assistant-speech'
import { useAssistantVoicePhase } from '../lib/assistant-voice'
import AssistantChips from './assistant/AssistantChips'
import AssistantCaption from './assistant/AssistantCaption'
import AssistantCards from './assistant/AssistantCard'
import AssistantAskLine from './assistant/AssistantAskLine'
import AssistantHistory from './assistant/AssistantHistory'
import AssistantNoticeList from './assistant/AssistantNoticeList'
import './AssistantView.css'

// Argos, the assistant (labs, and its own switch in Settings, About).
//
// The orb follows one running intervention (App picks it: one waiting on you first) and
// shows what it is doing: resting, thinking, running a command, waiting on you, or saying
// its latest note. Under it, a line to ask Argos something: it answers from a snapshot of
// the app's state and can act on nothing, so approvals are still answered in the
// intervention's workspace. It also says, unasked, what happened elsewhere in the app (a
// chat or another intervention now waits on you, or ended), and keeps the last few listed.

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

/** How many notices are said in full, and how many stay listed under the orb. */
const NOTICES_SAID = 3
const NOTICES_LISTED = 3

export default function AssistantView({ focusId, lastId, waiting, working, runningCount, onOpen, openNotice, onIntent }: Props) {
  const t = useT()
  const { events } = useOpsEvents(focusId ?? lastId ?? undefined)
  const running = focusId !== null

  const talk = useAssistantTalk()
  const asking = talk.phase === 'asking' || talk.phase === 'answering'

  // A note is "spoken" for a while after it lands, and a finished answer holds the caption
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
  // The day's first line: fixed text from the day's counts, once per local day per viewer,
  // when the setting is on and the view is looked at. Said as a notice is: no model runs.
  const prefs = useAssistantPrefs()
  const glance = useAssistantGlance(talk.turns.length)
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
  const captionText =
    view.caption.kind === 'talk-error' && talk.error === 'budget' && talk.budget
      ? t('app.assistant.ask.budget', { spent: talk.budget.spentUsd.toFixed(2), budget: talk.budget.budgetUsd.toFixed(2) })
      : captionFor(t, view.caption)
  const speaking = (view.caption.kind === 'note' && view.caption.fresh) || view.caption.kind === 'notice'
  // Only a note is typed out: an answer already arrives a piece at a time.
  const typed = useTypewriter(speaking ? captionText : '', speaking)
  // An answer is shown as it streams in; while it does, the caption follows its end.
  const streaming = view.caption.kind === 'answer' && view.caption.streaming
  const loud = speaking || view.caption.kind === 'answer'

  // The last few, newest first: what was said does not stay in the caption.
  const listed = notices.list.slice(-NOTICES_LISTED).reverse()

  return (
    <div className="view assistant">
      <p className={`assistant-status ${orbState}`} role="status">
        {t(view.ready && orbState === 'idle' ? 'app.assistant.state.ready' : `app.assistant.state.${orbState}`)}
        {runningCount > 1 && <span className="assistant-count">{plural(t, 'app.assistant.more', runningCount - 1)}</span>}
      </p>
      <AssistantOrb state={orbState} />
      <AssistantCaption
        text={speaking ? typed : captionText}
        loud={loud}
        streaming={streaming}
        announce={announcementFor(view.caption, captionText)}
        footer={
          view.caption.kind === 'answer' && !streaming && talk.cost
            ? t('app.assistant.cost', { model: shortModel(talk.cost.model), cost: `$${talk.cost.costUsd.toFixed(3)}` })
            : undefined
        }
      />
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
      <div className="assistant-actions">
        {running && onOpen && (
          <button type="button" className="btn-ghost" onClick={onOpen}>
            {t('app.assistant.open')}
          </button>
        )}
        {!asking && (talk.turns.length > 0 || talk.conversationId) && (
          <button type="button" className="btn-ghost" onClick={newConversation}>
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
      <AssistantChips glance={glance} asking={asking} />
      <AssistantNoticeList notices={listed} openNotice={openNotice} />
      <AssistantHistory />
    </div>
  )
}

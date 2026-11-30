// What the assistant orb (labs) shows, folded from what App already knows about the
// interventions: whether one is running, whether it waits on the operator, and its ledger
// lines (useOpsEvents). Pure, so the folding can be tested without a window.
//
// Running and waiting come from App, never from the events: the ledger has no line for
// "between calls", nor for the plan prompt, and a terminal that dies logs no run.end, so
// a state machine on events alone would stick. The events only add the detail: the call in
// flight and the model's latest note.

export type OrbState = 'idle' | 'listen' | 'think' | 'speak'

export type OrbCaption =
  | { kind: 'none' }
  /** A question to Argos is on its way and nothing has come back yet; `lookup`: it is
   *  looking something up (the tool's name, as main sent it). */
  | { kind: 'asking'; lookup?: string }
  /** Argos's answer: as it streams, then kept. */
  | { kind: 'answer'; text: string; streaming: boolean }
  /** The question could not be answered; `reason` is main's. */
  | { kind: 'talk-error'; reason: string }
  /** Something Argos says unasked: an intervention or a chat waits on you, or has ended. */
  | { kind: 'notice'; text: string }
  /** Nothing runs, and the intervention last followed has ended: how, and its summary. */
  | { kind: 'ended'; outcome: 'ok' | 'followUps' | 'failed' | 'stopped'; text?: string }
  /** The model is working and has said nothing yet in this run. */
  | { kind: 'thinking' }
  /** The CLI is up but not working: it waits for the operator to type. Its latest note, if any. */
  | { kind: 'ready'; text?: string }
  /** A command (or a plan) waits on the operator's answer; `ask`: a command the model
   *  asked the operator to run themselves, not an approval. */
  | { kind: 'waiting'; text?: string; host?: string; ask?: true }
  /** A call the gate let through is running. */
  | { kind: 'call'; text: string; host?: string }
  /** The model's latest note: spoken while fresh, then kept, quiet, while it works. */
  | { kind: 'note'; text: string; fresh: boolean }

export interface OrbView {
  state: OrbState
  caption: OrbCaption
  /** The orb is still, but an intervention is open with its CLI at the prompt: "Ready",
   *  not "Resting". Kept apart from the caption, which a conversation may take over. */
  ready?: true
}

/** The bits of a ledger line the fold reads; OpsLiveEvent fits it. */
export interface OrbEventLine {
  line: { at: string; event: { kind: string; runId?: string; callId?: string } & Record<string, unknown> }
}

/** The approval or operator request the run waits on, as App holds it. */
export interface OrbPending {
  text?: string
  host?: string
  /** A command the model asked the operator to run (ask_operator), not an approval. */
  ask?: true
}

export interface OrbInput {
  /** False: nothing runs, and `events` are those of the intervention last followed, if any. */
  running: boolean
  /** The intervention's terminal is producing output: the CLI is in a turn. False while it
   *  sits at its prompt, which is most of an intervention's life. */
  working: boolean
  /** Set when the run waits on the operator; its text may be absent (a plan prompt). */
  waiting: OrbPending | null
  events: readonly OrbEventLine[]
  now: number
}

/** How long a fresh note is "spoken": long enough to type it out and read it. */
export function speakMs(text: string): number {
  return Math.min(12_000, 2_500 + 45 * text.length)
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined)

/** A call's one line: the rule's title, else the argv, else the path it touches. */
function callText(decided: Record<string, unknown>): string | undefined {
  const argv = Array.isArray(decided.argv) ? decided.argv.filter((a): a is string => typeof a === 'string') : []
  return str(decided.title) ?? (argv.length ? argv.join(' ') : undefined) ?? str(decided.path)
}

/** The lines of the latest run: from its run.start on, or every line if none is logged. */
function latestRun(events: readonly OrbEventLine[]): readonly OrbEventLine[] {
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i].line.event.kind === 'run.start') return events.slice(i)
  }
  return events
}

/**
 * How the latest run ended, for the caption at rest: only when its run.end is logged (a
 * terminal that died logs none, and then there is nothing to claim), with its last
 * summary note when it wrote one. A run that ended ok but left an action note, or an
 * operator request unanswered or declined, is "followUps": the same evidence main reads
 * for the notice (ops-audit-pure's interventionOutcome), counted here from the same lines.
 */
function endedCaption(run: readonly OrbEventLine[]): OrbCaption {
  let end: Record<string, unknown> | undefined
  let summary: string | undefined
  let actions = 0
  const asks = new Map<string, boolean>()
  for (const { line } of run) {
    const e = line.event
    if (e.kind === 'run.end') end = e
    else if (e.kind === 'note') {
      const note = e.note as { kind?: unknown; text?: unknown } | undefined
      if (note?.kind === 'summary') summary = str(note.text) ?? summary
      else if (note?.kind === 'action') actions++
    } else if (e.kind === 'operator.asked' && typeof e.askId === 'string') asks.set(e.askId, false)
    else if (e.kind === 'operator.answered' && typeof e.askId === 'string' && asks.has(e.askId)) asks.set(e.askId, e.declined !== true)
  }
  const left = actions + [...asks.values()].filter((answered) => !answered).length
  if (!end) return { kind: 'none' }
  const outcome = end.aborted === true ? 'stopped' : end.ok === true ? (left > 0 ? 'followUps' : 'ok') : 'failed'
  return { kind: 'ended', outcome, text: summary }
}

export function orbView({ running, working, waiting, events, now }: OrbInput): OrbView {
  if (!running) return { state: 'idle', caption: endedCaption(latestRun(events)) }
  if (waiting) {
    const caption: OrbCaption = { kind: 'waiting', text: str(waiting.text), host: str(waiting.host) }
    if (waiting.ask) caption.ask = true
    return { state: 'listen', caption }
  }

  const run = latestRun(events)
  const decided = new Map<string, Record<string, unknown>>()
  const inFlight = new Set<string>()
  let lastStarted: string | undefined
  let note: { text: string; at: number } | undefined
  for (const { line } of run) {
    const e = line.event
    const callId = typeof e.callId === 'string' ? e.callId : undefined
    if (e.kind === 'call.decided' && callId) decided.set(callId, e)
    else if (e.kind === 'call.started' && callId) {
      inFlight.add(callId)
      lastStarted = callId
    } else if (e.kind === 'call.finished' && callId) inFlight.delete(callId)
    else if (e.kind === 'note') {
      const text = str((e.note as { text?: unknown } | undefined)?.text)
      const at = Date.parse(line.at)
      if (text) note = { text, at: Number.isFinite(at) ? at : 0 }
    }
  }

  if (lastStarted && inFlight.has(lastStarted)) {
    const d = decided.get(lastStarted)
    const text = d ? callText(d) : undefined
    if (text) return { state: 'think', caption: { kind: 'call', text, host: str(d?.host) } }
  }
  // A fresh note is spoken even when the turn has just ended: a summary is the last thing
  // a turn writes.
  if (note && now - note.at < speakMs(note.text)) {
    return { state: 'speak', caption: { kind: 'note', text: note.text, fresh: true } }
  }
  if (!working) return { state: 'idle', caption: { kind: 'ready', text: note?.text }, ready: true }
  if (note) return { state: 'think', caption: { kind: 'note', text: note.text, fresh: false } }
  return { state: 'think', caption: { kind: 'thinking' } }
}

/** An ops approval as App queues it: the bits the caption reads. */
interface PendingApproval {
  appSessionId: string
  ops?: { tool: string; hostName: string; title?: string; argv?: string[]; path?: string }
}

/** An ask_operator request as App queues it. */
interface PendingOperatorAsk {
  appSessionId: string
  cmd: string
  hostName?: string
}

/**
 * What the followed intervention waits on, or null when it waits on nothing: an approval
 * first (its command, or nothing for a plan), else a command the model asked the operator
 * to run. A first touch of a host names the host.
 */
export function pendingForOrb(
  focusId: string | null,
  approvals: readonly PendingApproval[],
  asks: readonly PendingOperatorAsk[]
): OrbPending | null {
  if (!focusId) return null
  const a = approvals.find((r) => r.ops && r.appSessionId === focusId)?.ops
  if (a) {
    if (a.tool === 'plan') return {}
    if (a.tool === 'host') return { text: a.hostName }
    const text = str(a.title) ?? (a.argv?.length ? a.argv.join(' ') : undefined) ?? str(a.path)
    return { text, host: a.hostName }
  }
  const ask = asks.find((r) => r.appSessionId === focusId)
  return ask ? { text: ask.cmd, host: ask.hostName, ask: true } : null
}

/**
 * Which intervention the orb follows when several run: one waiting on the operator first
 * (that is where attention is needed), else the most recently started. `running` is in
 * start order, as App's set keeps it.
 */
export function orbFocus(running: readonly string[], waiting: ReadonlySet<string>): string | null {
  for (const id of running) if (waiting.has(id)) return id
  return running.length ? running[running.length - 1] : null
}

// ─── The conversation, over the orb ─────────────────────────────────────────

/** The conversation with Argos as the view folds it: its phase, the answer so far, and
 *  when the phase began (for how long a finished answer holds the caption). */
export interface TalkState {
  phase: 'idle' | 'asking' | 'answering' | 'done' | 'error'
  text: string
  at: number
  error?: string
  /** asking only: the lookup Argos is doing right now. */
  lookup?: string
}

/** How long a finished answer keeps the caption while the orb has something else to show. */
export function answerHoldMs(text: string): number {
  return Math.min(30_000, 6_000 + 60 * text.length)
}

/**
 * The orb's view with the conversation laid over it. A question in flight and its answer
 * take the caption. A finished answer is spoken, then keeps it for a while, and for as long as the orb has
 * nothing of its own to say. "Waiting for you" is never hidden: the state stays, whatever
 * the caption shows, because an approval must not go unseen behind a chat.
 */
export function withTalk(orb: OrbView, talk: TalkState, now: number): OrbView {
  const state = (s: OrbState): OrbState => (orb.state === 'listen' ? 'listen' : s)
  switch (talk.phase) {
    case 'asking':
      return { state: state('think'), caption: talk.lookup ? { kind: 'asking', lookup: talk.lookup } : { kind: 'asking' } }
    case 'answering':
      return { state: state('speak'), caption: { kind: 'answer', text: talk.text, streaming: true } }
    case 'error':
      if (now - talk.at > 15_000) return orb
      return { ...orb, caption: { kind: 'talk-error', reason: talk.error ?? 'error' } }
    case 'done': {
      if (!talk.text) return orb
      // Just in: it is being said. An engine that does not stream hands the whole answer
      // over at once, so "speaking" cannot depend on having seen it arrive in pieces.
      if (now - talk.at < speakMs(talk.text)) {
        return { state: state('speak'), caption: { kind: 'answer', text: talk.text, streaming: false } }
      }
      // Said already: something new from the intervention (a note it is speaking, a
      // prompt waiting on the operator) takes the caption back at once.
      if (orb.state === 'speak' || orb.state === 'listen') return orb
      const held = now - talk.at < answerHoldMs(talk.text)
      const orbSilent = orb.caption.kind === 'none' || (orb.caption.kind === 'ready' && !orb.caption.text)
      if (!held && !orbSilent) return orb
      return { ...orb, caption: { kind: 'answer', text: talk.text, streaming: false } }
    }
    default:
      return orb
  }
}

// ─── What Argos says unasked ────────────────────────────────────────────────

/**
 * The view with a notice laid over it, for as long as the notice is being said. A question
 * in flight and its answer as it streams come first: the notice stays in the list under
 * the orb. A finished answer gives way and takes the caption back after. As in withTalk,
 * "Waiting for you" stays.
 */
export function withNotice(view: OrbView, talk: TalkState, said: { text: string; at: number } | null, now: number): OrbView {
  if (!said || !said.text || now - said.at >= speakMs(said.text)) return view
  if (talk.phase === 'asking' || talk.phase === 'answering') return view
  return { ...view, state: view.state === 'listen' ? 'listen' : 'speak', caption: { kind: 'notice', text: said.text } }
}

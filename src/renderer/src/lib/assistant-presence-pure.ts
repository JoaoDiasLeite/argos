// What the main window tells Argos's windows outside it (the summon window, the mini orb):
// its state, the unseen notices and whether something waits on the user. Folded from what
// App already holds, so it costs nothing to keep up. Enums and counts only (rules 8 and 10).
//
// It is coarser than the view's orb: the view also reads the followed intervention's ledger
// lines and a clock (a fresh note "speaks" for a while), which App does not hold. Here a
// question to Argos thinks and its answer streaming in speaks; otherwise an intervention
// waiting on the operator listens, one whose CLI is in a turn thinks, and the rest is idle.

import type { TalkState } from './assistant-orb-pure'
import type { AssistantPresence } from '../types'

export interface PresenceInput {
  /** The followed intervention waits on the operator (an approval, a plan, a request). */
  waiting: boolean
  /** The followed intervention's terminal is producing output. */
  working: boolean
  /** The conversation with Argos, in this window. */
  talk: TalkState['phase']
  unseen: number
  /** Anything waits on the user: an approval, an operator request, a chat at its prompt. */
  needsYou: boolean
}

export function presenceOf(i: PresenceInput): AssistantPresence {
  const state: AssistantPresence['state'] = i.waiting
    ? 'listen'
    : i.talk === 'asking'
      ? 'think'
      : i.talk === 'answering'
        ? 'speak'
        : i.working
          ? 'think'
          : 'idle'
  const unseen = Number.isFinite(i.unseen) ? Math.max(0, Math.floor(i.unseen)) : 0
  return { state, unseen, needsYou: i.needsYou || i.waiting }
}

/** A stable key for a presence, to send it only when it changes. */
export function presenceKey(p: AssistantPresence): string {
  return `${p.state}|${p.unseen}|${p.needsYou ? 1 : 0}`
}

/** The orb's badge: nothing at 0, the count up to 99, then "99+". */
export function unseenBadge(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return ''
  return n > 99 ? '99+' : String(Math.floor(n))
}

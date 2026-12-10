import { useSyncExternalStore } from 'react'
import { foldNotices, markSeen, toSay, withFollowUps, type Notice, type Observed } from './assistant-notices-pure'

// What Argos, the assistant (labs), has to tell without being asked. Held at module level,
// like its conversation: App feeds it what it observes whatever view is open, and the
// assistant view says the unseen ones when it is looked at. It lasts as long as the window;
// nothing of it is saved, and nothing here starts a model.

export interface Store {
  list: readonly Notice[]
  /** What the orb says now: the notices that were unseen when the view was last looked at. */
  said: { notices: readonly Notice[]; at: number } | null
}

/** After collecting starts, how long observations only set the baseline. The lists of
 *  terminals already working or waiting reach App a moment after it mounts, and what was
 *  true before Argos was listening is not news. */
const SETTLE_MS = 4000

let state: Store = { list: [], said: null }
let prev: Observed | null = null
let armAt = 0
const listeners = new Set<() => void>()

function set(next: Store): void {
  state = next
  for (const l of listeners) l()
}

/** One more observation from App, while the assistant is on. */
export function observeForAssistant(next: Observed, now = Date.now()): void {
  if (!prev) armAt = now + SETTLE_MS
  if (!prev || now < armAt) {
    prev = next
    return
  }
  const before = state.list
  const list = foldNotices(before, prev, next, now)
  prev = next
  if (list === before) return
  set({ ...state, list })
  // An intervention that ended: main knows from its ledger whether it left things for the
  // user. Asked once per new notice; the notice changes only if it is still the same one.
  for (const n of list) {
    if (n.subject === 'intervention' && n.kind === 'ended' && !before.includes(n)) void upgradeIfFollowUps(n)
  }
}

async function upgradeIfFollowUps(n: Notice): Promise<void> {
  try {
    const r = await window.electronAPI.assistantInterventionOutcome(n.subjectId)
    if (r?.outcome !== 'finished-with-follow-ups') return
    const list = withFollowUps(state.list, n.key, n.at)
    if (list === state.list) return
    // Said already, in the few moments since: the caption follows it.
    const said = state.said ? { ...state.said, notices: withFollowUps(state.said.notices, n.key, n.at) } : null
    set({ list, said })
  } catch {
    // No answer: the notice stays as it was.
  }
}

/** The assistant went off: forget everything, and start from a new baseline if it returns. */
export function resetAssistantNotices(): void {
  prev = null
  if (state.list.length || state.said) set({ list: [], said: null })
}

/** The view is being looked at: every notice is seen, and the unseen ones are said. */
export function sayUnseenNotices(now = Date.now()): void {
  const list = markSeen(state.list)
  if (list === state.list) return
  const say = toSay(state.list)
  set({ list, said: say.length ? { notices: say, at: now } : state.said })
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const snapshot = (): Store => state

export function useAssistantNotices(): Store {
  return useSyncExternalStore(subscribe, snapshot)
}

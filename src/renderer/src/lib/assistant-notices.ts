import { useSyncExternalStore } from 'react'
import { foldNotices, markSeen, toSay, type Notice, type Observed } from './assistant-notices-pure'

// What Argos, the assistant (labs), has to tell without being asked. Held at module level,
// like its conversation: App feeds it what it observes whatever view is open, and the
// assistant view says the unseen ones when it is looked at. It lasts as long as the window;
// nothing of it is saved, and nothing here starts a model.

interface Store {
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
  const list = foldNotices(state.list, prev, next, now)
  prev = next
  if (list !== state.list) set({ ...state, list })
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

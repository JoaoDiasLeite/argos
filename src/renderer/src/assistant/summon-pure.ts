// The pure parts of Argos's summon window (assistant.html#summon): the state its small dot
// shows, and which saved conversation it picks up. No window here, so both are tested.

import type { OrbState, TalkState } from '../lib/assistant-orb-pure'
import type { AssistantHistoryList, AssistantPresence } from '../types'

/**
 * The dot's state: the main window's presence with this window's own question laid over
 * it. "Waiting for you" (listen) always shows, as in the view: a question here must not
 * hide an approval elsewhere. A question in flight here thinks, its answer streaming in
 * speaks; otherwise the main window's state, idle before it has said one.
 */
export function summonState(presence: AssistantPresence | null, phase: TalkState['phase']): OrbState {
  if (presence?.state === 'listen') return 'listen'
  if (phase === 'asking') return 'think'
  if (phase === 'answering') return 'speak'
  return presence?.state ?? 'idle'
}

/** "YYYY-MM-DD" of `ms`, local, as main names the history's days. */
export function localDayStamp(ms: number): string {
  const d = new Date(ms)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/**
 * The conversation the summon window continues: today's latest, by its last turn, so a
 * question asked here follows what was asked in the main window today. Null when nothing
 * was kept today (or saving is off): the window starts a new one.
 */
export function todaysLatest(list: AssistantHistoryList | null | undefined, today: string): string | null {
  const day = list?.days.find((d) => d.day === today)
  if (!day || day.conversations.length === 0) return null
  let best = day.conversations[0]
  for (const c of day.conversations) if (c.at > best.at) best = c
  return best.id
}

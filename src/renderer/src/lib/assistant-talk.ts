import { useSyncExternalStore } from 'react'
import type { TalkState } from './assistant-orb-pure'

// The conversation with Argos, the assistant (labs). Held at module level, like the ops
// event buffers, so leaving the assistant view does not lose it or the answer still on its
// way: the subscription to the stream outlives any one mount. It lasts as long as the
// window; nothing of it is saved.

export interface TalkTurn {
  role: 'user' | 'assistant'
  text: string
}

interface Store extends TalkState {
  /** Finished exchanges, oldest first: what goes back with the next question. */
  turns: TalkTurn[]
  /** The question on screen: the one in flight, or the last one answered. */
  question: string
}

const HISTORY_SENT = 8

let state: Store = { phase: 'idle', text: '', at: 0, turns: [], question: '' }
let askId: string | null = null
let subscribed = false
const listeners = new Set<() => void>()

function set(patch: Partial<Store>): void {
  state = { ...state, ...patch }
  for (const l of listeners) l()
}

function ensureSubscribed(): void {
  if (subscribed) return
  subscribed = true
  window.electronAPI.onAssistantDelta((data) => {
    if (!data || data.askId !== askId || typeof data.text !== 'string') return
    set({ phase: 'answering', text: state.text + data.text, lookup: undefined })
  })
  // A lookup voids what was said before it: back to thinking, with what is being looked up.
  window.electronAPI.onAssistantLookup((data) => {
    if (!data || data.askId !== askId) return
    set({ phase: 'asking', text: '', lookup: typeof data.tool === 'string' ? data.tool : 'other' })
  })
}

/** Asks Argos. A question while one is in flight is dropped: one at a time. */
export async function askAssistant(raw: string): Promise<void> {
  const question = raw.trim()
  if (!question || askId) return
  ensureSubscribed()
  const id = `ask_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
  askId = id
  const history = state.turns.slice(-HISTORY_SENT)
  set({ phase: 'asking', text: '', error: undefined, lookup: undefined, question, at: Date.now() })
  let res: Awaited<ReturnType<typeof window.electronAPI.assistantAsk>>
  try {
    res = await window.electronAPI.assistantAsk({ askId: id, question, history })
  } catch (err) {
    res = { ok: false, reason: 'error', error: err instanceof Error ? err.message : String(err) }
  }
  if (askId !== id) return
  askId = null
  if (res.ok) {
    // The whole answer as main collected it: a delta lost on the way must not leave a gap.
    const text = res.text || state.text
    set({
      phase: 'done',
      text,
      lookup: undefined,
      at: Date.now(),
      turns: [...state.turns, { role: 'user', text: question }, { role: 'assistant', text }]
    })
  } else if (res.reason === 'stopped') {
    // What had arrived stays on screen, but a cut answer is not kept as history.
    set({ phase: state.text ? 'done' : 'idle', at: Date.now() })
  } else {
    set({ phase: 'error', error: res.reason, text: '', at: Date.now() })
  }
}

/** Stops the question in flight, if any. */
export function stopAssistant(): void {
  if (askId) void window.electronAPI.assistantStop(askId).catch(() => undefined)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const snapshot = (): Store => state

/** The conversation as it stands. */
export function useAssistantTalk(): Store {
  return useSyncExternalStore(subscribe, snapshot)
}

import { useSyncExternalStore } from 'react'
import type { TalkState } from './assistant-orb-pure'
import type { AssistantSavedTurn } from '../types'
import { entriesOf, type CardEntry } from './assistant-cards'
import { bargeSpeech } from './assistant-speech'

// The conversation with Argos, the assistant (labs). Held at module level, like the ops
// event buffers, so leaving the assistant view does not lose it or the answer still on its
// way: the subscription to the stream outlives any one mount. Main saves each answered turn
// when the user keeps conversations (Settings); this store holds the one on screen, its id
// as main gave it, and a past exchange pinned to the next question.

export interface TalkTurn {
  role: 'user' | 'assistant'
  text: string
  /** When it was asked or answered: for the view only, never sent back. */
  at?: number
  /** An answer's model and estimated cost in USD: for the view only. */
  cost?: { model: string; costUsd: number }
}

export interface PinnedExchange {
  question: string
  answer: string
}

interface Store extends TalkState {
  /** Finished exchanges, oldest first: what goes back with the next question. */
  turns: TalkTurn[]
  /** The question on screen: the one in flight, or the last one answered. */
  question: string
  /** The conversation the next question continues: main's id, from the last answer or from
   *  "Continue" on a saved one. Null starts a new one. */
  conversationId: string | null
  /** A past exchange that goes with the next question only. */
  pinned: PinnedExchange | null
  /** Set with a 'budget' refusal: what was spent today and the daily budget, in USD. */
  budget?: { spentUsd: number; budgetUsd: number }
  /** The answer on screen: the model that gave it and what it cost, estimated, in USD. */
  cost?: { model: string; costUsd: number }
  /** What Argos proposed with the answer on screen: gone at the next question, when
   *  dismissed or used, or when main's expiry passes (the view looks at the clock). */
  cards: CardEntry[]
}

const HISTORY_SENT = 8
/** How many saved exchanges "Continue" loads (the question sends the last 8 turns of them). */
const CONTINUE_TURNS = 8

let state: Store = { phase: 'idle', text: '', at: 0, turns: [], question: '', conversationId: null, pinned: null, cards: [] }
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
export async function askAssistant(raw: string, opts: { acknowledgeBudget?: boolean } = {}): Promise<void> {
  const question = raw.trim()
  if (!question || askId) return
  ensureSubscribed()
  // A new question silences the answer still being read out (main stops it too).
  bargeSpeech()
  const id = `ask_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
  askId = id
  const history = state.turns.slice(-HISTORY_SENT).map(({ role, text }) => ({ role, text }))
  const askedAt = Date.now()
  const pinned = state.pinned
  const conversationId = state.conversationId
  set({ phase: 'asking', text: '', error: undefined, budget: undefined, cost: undefined, lookup: undefined, question, at: askedAt, cards: [] })
  let res: Awaited<ReturnType<typeof window.electronAPI.assistantAsk>>
  try {
    res = await window.electronAPI.assistantAsk({
      askId: id,
      question,
      history,
      ...(conversationId ? { conversationId } : {}),
      ...(pinned ? { pinned } : {}),
      ...(opts.acknowledgeBudget ? { acknowledgeBudget: true } : {})
    })
  } catch {
    // What went wrong on the way is not shown: the view has one line for it.
    res = { ok: false, reason: 'error' }
  }
  if (askId !== id) return
  askId = null
  if (res.ok) {
    // The whole answer as main collected it: a delta lost on the way must not leave a gap.
    const text = res.text || state.text
    const cost = res.model ? { model: res.model, costUsd: res.costUsd } : undefined
    set({
      phase: 'done',
      text,
      lookup: undefined,
      at: Date.now(),
      turns: [...state.turns, { role: 'user', text: question, at: askedAt }, { role: 'assistant', text, at: Date.now(), cost }],
      conversationId: res.conversationId,
      cost,
      cards: entriesOf(res.cards),
      // A pin goes with one question: the one just answered. A pin set while it was in
      // flight waits for the next. A failed question keeps it for the retry.
      pinned: state.pinned === pinned ? null : state.pinned
    })
  } else if (res.reason === 'stopped' && state.text) {
    // What had arrived stays on screen, but a cut answer is not kept as history. A stop
    // before any word came says so in its own line, below.
    set({ phase: 'done', at: Date.now(), cards: [] })
  } else {
    set({
      phase: 'error',
      error: res.reason,
      budget: res.reason === 'budget' ? { spentUsd: res.spentUsd ?? 0, budgetUsd: res.budgetUsd ?? 0 } : undefined,
      text: '',
      at: Date.now()
    })
  }
}

/** Stops the question in flight, if any. */
export function stopAssistant(): void {
  if (askId) void window.electronAPI.assistantStop(askId).catch(() => undefined)
}

/** A saved conversation's last turns become the conversation on screen, its id kept, so the
 *  next question continues it. False when it is gone (forgotten, pruned) or a question is
 *  in flight. */
export async function continueConversation(conversationId: string): Promise<boolean> {
  if (askId) return false
  let saved: AssistantSavedTurn[] = []
  try {
    saved = await window.electronAPI.assistantHistoryGet(conversationId)
  } catch {
    saved = []
  }
  if (askId || !saved.length) return false
  const last = saved.slice(-CONTINUE_TURNS)
  const end = last[last.length - 1]
  set({
    phase: 'done',
    text: end.answer,
    question: end.question,
    error: undefined,
    cost: end.model ? { model: end.model, costUsd: end.costUsd } : undefined,
    lookup: undefined,
    cards: [],
    at: Date.now(),
    turns: last.flatMap((t): TalkTurn[] => [
      { role: 'user', text: t.question, at: t.at },
      { role: 'assistant', text: t.answer, at: t.at, cost: t.model ? { model: t.model, costUsd: t.costUsd } : undefined }
    ]),
    conversationId
  })
  return true
}

/** Pins a past exchange to the next question (one at a time; a new pin replaces it, null
 *  unpins). */
export function pinExchange(exchange: PinnedExchange | null): void {
  set({ pinned: exchange && exchange.question.trim() && exchange.answer.trim() ? exchange : null })
}

/** Leaves the conversation on screen behind: the next question starts a new one. */
export function newConversation(): void {
  if (askId) return
  set({ phase: 'idle', text: '', question: '', error: undefined, budget: undefined, cost: undefined, lookup: undefined, turns: [], conversationId: null, pinned: null, cards: [] })
}

/** A card is done with: dismissed, or used. */
export function removeCard(id: string): void {
  if (state.cards.some((e) => e.card.id === id)) set({ cards: state.cards.filter((e) => e.card.id !== id) })
}

/** A card whose click came back empty (expired, used, or the switch went off): it says so. */
export function markCardGone(id: string): void {
  set({ cards: state.cards.map((e) => (e.card.id === id ? { ...e, gone: true as const } : e)) })
}

/** "Forget all": main deletes every saved conversation and fact, and the conversation on
 *  screen goes with them. */
export async function forgetAll(): Promise<boolean> {
  let ok = false
  try {
    ok = (await window.electronAPI.assistantHistoryForget()).ok
  } catch {
    ok = false
  }
  if (ok) newConversation()
  return ok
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

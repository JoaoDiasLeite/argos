// What Argos, the assistant (labs), says without being asked: that an intervention or a
// chat now waits on you, or has ended. Folded from two observations of what App already
// tracks, so no model runs for it: a notice is a fixed sentence around a name.
//
// A notice names the thing and what happened, nothing else: no command line, no output, and
// no claim on how a run went (its run.end may not be at hand). Notices stay in a list, in a
// view meant to stay open.

/** What a thing waits on, as far as App can tell. */
export type WaitKind = 'approval' | 'plan' | 'ask' | 'input'

export interface ObservedItem {
  id: string
  /** As its tab or the sidebar names it. Kept from the observation before: a thing that
   *  has ended is no longer anywhere to read its name from. */
  name: string
  waiting: WaitKind | null
}

export interface Observed {
  /** The interventions whose CLI is running. */
  interventions: readonly ObservedItem[]
  /** The chats that are working or waiting on the user; an idle chat is not listed. */
  chats: readonly ObservedItem[]
  /** What the user is looking at right now: the chats on screen, the workspace open. */
  onScreen: readonly string[]
  /** The intervention the orb follows: the orb already says what it does. */
  followed: string | null
}

export type NoticeSubject = 'intervention' | 'chat'

export interface Notice {
  /** Subject, id and kind: one unseen notice stands per key. */
  key: string
  subject: NoticeSubject
  subjectId: string
  kind: 'needs-you' | 'ended'
  name: string
  /** needs-you only. */
  waiting?: WaitKind
  /** ended intervention only: main confirmed from its run.end that it left things for you. */
  followUps?: true
  at: number
  seen: boolean
}

export const NOTICES_KEPT = 20
const NAME_MAX = 60

const clip = (s: string): string => {
  const one = s.replace(/\s+/g, ' ').trim()
  return one.length > NAME_MAX ? `${one.slice(0, NAME_MAX - 1)}…` : one
}

/** What an intervention or a chat waits on: an approval first, else an operator request,
 *  else (a chat) the CLI's own prompt drawn in its terminal. */
export function waitKind(
  id: string,
  approvals: readonly { appSessionId: string; ops?: { tool: string } }[],
  asks: readonly { appSessionId: string }[],
  terminalWaits: boolean
): WaitKind | null {
  const a = approvals.find((r) => r.appSessionId === id)
  if (a) return a.ops?.tool === 'plan' ? 'plan' : 'approval'
  if (asks.some((r) => r.appSessionId === id)) return 'ask'
  return terminalWaits ? 'input' : null
}

function drafts(prev: Observed, next: Observed, now: number): Notice[] {
  const out: Notice[] = []
  const onScreen = new Set([...prev.onScreen, ...next.onScreen])
  const add = (subject: NoticeSubject, item: ObservedItem, kind: Notice['kind'], orbShowsIt: boolean): void => {
    // On screen, before or now: the user saw it happen, or made it happen (Stop, an ×).
    // And no notice for what the orb itself shows, so a count always leads to something.
    if (onScreen.has(item.id) || orbShowsIt) return
    const n: Notice = {
      key: `${subject}:${item.id}:${kind}`,
      subject,
      subjectId: item.id,
      kind,
      name: clip(item.name),
      at: now,
      seen: false
    }
    if (kind === 'needs-you' && item.waiting) n.waiting = item.waiting
    out.push(n)
  }
  const pass = (subject: NoticeSubject, before: readonly ObservedItem[], after: readonly ObservedItem[]): void => {
    const was = new Map(before.map((i) => [i.id, i]))
    const is = new Map(after.map((i) => [i.id, i]))
    for (const item of after) {
      if (item.waiting && !was.get(item.id)?.waiting) {
        // The orb follows the one that waits, and says so itself.
        add(subject, item, 'needs-you', subject === 'intervention' && next.followed === item.id)
      }
    }
    for (const item of before) {
      if (is.has(item.id)) continue
      // An intervention is listed while its CLI lives, so leaving the list is its end. A
      // chat is listed while it works or waits: leaving it from waiting is the user's
      // answer (or a prompt dismissed), not an end. Leaving it from working is "it
      // stopped", which the sentence must not call done: a CLI parked on a question it
      // drew in its terminal looks the same until (and unless) it notifies.
      if (subject === 'chat' && item.waiting) continue
      // At rest the orb says how the one it last followed ended. With another one still
      // running the orb moves on to it, and this end would be said nowhere.
      add(subject, item, 'ended', subject === 'intervention' && prev.followed === item.id && next.followed === null)
    }
  }
  pass('intervention', prev.interventions, next.interventions)
  pass('chat', prev.chats, next.chats)
  return out
}

/**
 * The notices after one more observation. An unseen notice is replaced by a newer one of
 * the same key, and dropped once it stopped being true: "needs you" when the thing no
 * longer waits, "ended" when it works again (the busy signal can flap between two bursts
 * of a turn). A seen one is history and stays.
 */
export function foldNotices(list: readonly Notice[], prev: Observed, next: Observed, now: number): readonly Notice[] {
  const fresh = drafts(prev, next, now)
  const state = new Map<string, ObservedItem>()
  for (const i of next.interventions) state.set(`intervention:${i.id}`, i)
  for (const i of next.chats) state.set(`chat:${i.id}`, i)
  const replaced = new Set(fresh.map((n) => n.key))
  const kept = list.filter((n) => {
    if (n.seen) return true
    if (replaced.has(n.key)) return false
    const now_ = state.get(`${n.subject}:${n.subjectId}`)
    if (n.kind === 'needs-you') return !!now_?.waiting
    return !now_
  })
  if (!fresh.length && kept.length === list.length) return list
  return [...kept, ...fresh].slice(-NOTICES_KEPT)
}

/** The unseen notices, oldest first: what Argos says when its view is looked at. */
export function toSay(list: readonly Notice[]): Notice[] {
  return list.filter((n) => !n.seen)
}

/**
 * `list` with the notice under `key` upgraded to "finished with follow-ups", only if that
 * very notice still stands: the same key and the `at` it had when main was asked (a newer
 * notice of the same key is another end, and must not take an old answer).
 */
export function withFollowUps(list: readonly Notice[], key: string, at: number): readonly Notice[] {
  if (!list.some((n) => n.key === key && n.at === at && !n.followUps)) return list
  return list.map((n) => (n.key === key && n.at === at ? { ...n, followUps: true as const } : n))
}

export function unseenCount(list: readonly Notice[]): number {
  let n = 0
  for (const x of list) if (!x.seen) n++
  return n
}

export function markSeen(list: readonly Notice[]): readonly Notice[] {
  return list.some((n) => !n.seen) ? list.map((n) => (n.seen ? n : { ...n, seen: true })) : list
}

/** One string an observation can be compared by: App rebuilds it on every render. */
export function observedKey(o: Observed): string {
  const items = (l: readonly ObservedItem[]): string => l.map((i) => `${i.id}\u0001${i.name}\u0001${i.waiting ?? ''}`).join('\u0002')
  return [items(o.interventions), items(o.chats), [...o.onScreen].sort().join('\u0002'), o.followed ?? ''].join('\u0003')
}

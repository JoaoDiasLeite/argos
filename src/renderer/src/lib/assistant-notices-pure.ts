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
  at: number
  seen: boolean
  /** Logged, but not said aloud: the orb shows the same thing of the one it follows. */
  quiet?: true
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
  const add = (subject: NoticeSubject, item: ObservedItem, kind: Notice['kind'], quiet: boolean): void => {
    // On screen, before or now: the user saw it happen, or made it happen (Stop, an ×).
    if (onScreen.has(item.id)) return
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
    if (quiet) n.quiet = true
    out.push(n)
  }
  const pass = (subject: NoticeSubject, before: readonly ObservedItem[], after: readonly ObservedItem[]): void => {
    const was = new Map(before.map((i) => [i.id, i]))
    const is = new Map(after.map((i) => [i.id, i]))
    for (const item of after) {
      if (item.waiting && !was.get(item.id)?.waiting) {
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
      add(subject, item, 'ended', subject === 'intervention' && prev.followed === item.id)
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

/** The unseen notices Argos says aloud, oldest first. */
export function toSay(list: readonly Notice[]): Notice[] {
  return list.filter((n) => !n.seen && !n.quiet)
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

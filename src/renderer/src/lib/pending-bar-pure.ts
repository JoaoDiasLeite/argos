/**
 * What the window-wide pending bar shows, and how much of it fits on its one line.
 *
 * The bar used to list every chat that was running or unread, one chip each, wrapping
 * onto as many rows as it took. `unread` is persisted, so a finished chat stayed on it
 * across restarts until you opened it, and a week of WSL chats piled up three rows deep.
 * Now:
 *   - a chip each only for what is live: waiting on you (`attention`, first) or working;
 *   - everything finished folds into one "N finished" pill with its own list;
 *   - "finished" means finished during this run of the app (`finished`, kept in memory by
 *     App.tsx). The persisted `unread` still drives the sidebar dot, but it alone no
 *     longer puts a chat on the bar;
 *   - the bar never wraps: chips that do not fit go behind a "+N" pill (see fitChips).
 */

export type PendingKind = 'attention' | 'working' | 'done'

export interface PendingPick {
  id: string
  kind: PendingKind
}

export interface PendingSets {
  /** On screen right now (seenIds in App.tsx): you can see it, so it is not listed. */
  seen: ReadonlySet<string>
  /** Working, by any signal (displayRunningIds). */
  running: ReadonlySet<string>
  /** Parked on an approval (attentionIds). */
  attention: ReadonlySet<string>
  /** Hidden from the bar with ×: memory only, never touches `unread`. */
  hidden: ReadonlySet<string>
  /** Left the running set during this run of the app, unseen. */
  finished: ReadonlySet<string>
}

/**
 * The chats on the bar, attention first, then working, then done; session order within
 * each group.
 *
 * A chat waiting on you is listed whether or not its terminal still counts as running: a
 * terminal parked on an approval goes quiet exactly like one that is done, and it used to
 * drop off the bar at the one moment it needed you. A done chat also needs `unread`, so
 * opening it anywhere (which clears the flag) takes it off the bar too.
 */
export function selectPending(
  sessions: ReadonlyArray<{ id: string; unread?: boolean }>,
  sets: PendingSets
): PendingPick[] {
  const attention: PendingPick[] = []
  const working: PendingPick[] = []
  const done: PendingPick[] = []
  for (const s of sessions) {
    if (sets.seen.has(s.id)) continue
    if (sets.attention.has(s.id)) {
      if (!sets.hidden.has(s.id)) attention.push({ id: s.id, kind: 'attention' })
    } else if (sets.running.has(s.id)) {
      if (!sets.hidden.has(s.id)) working.push({ id: s.id, kind: 'working' })
    } else if (sets.finished.has(s.id) && s.unread) {
      done.push({ id: s.id, kind: 'done' })
    }
  }
  return [...attention, ...working, ...done]
}

/** `set` without `ids`, or `set` itself when none of them were in it, so a state setter
 *  handed the result does not re-render for nothing. */
export function withoutIds<T>(set: Set<T>, ids: Iterable<T>): Set<T> {
  let next: Set<T> | null = null
  for (const id of ids) {
    if (!(next ?? set).has(id)) continue
    next ??= new Set(set)
    next.delete(id)
  }
  return next ?? set
}

/**
 * How many of the live chips fit on the line, in order, the rest going behind "+N".
 *
 * `widths` are the chips' natural widths, `available` the room the chip track has (the
 * finished pill sits outside it, so it is already paid for). When they do not all fit,
 * room is kept for the "+N" pill itself. Never negative, never more than `widths.length`.
 * An unmeasured track (0 wide, before the first layout) shows them all rather than none.
 */
export function fitChips(widths: readonly number[], available: number, gap: number, overflowWidth: number): number {
  const n = widths.length
  if (n === 0 || available <= 0) return n
  const total = widths.reduce((a, w) => a + w, 0) + gap * (n - 1)
  if (total <= available) return n
  let used = 0
  let k = 0
  for (const w of widths) {
    const next = used + (k > 0 ? gap : 0) + w
    if (next + gap + overflowWidth > available) break
    used = next
    k++
  }
  return k
}

/**
 * Whether a terminal chat's transcript grew since the last read, and the length to
 * remember for the next one.
 *
 * Measured against a high-water mark of reads that got to the end of the file. A read
 * that failed part-way (main's `complete: false`; `\\wsl.localhost` drops out now and
 * then) neither counts nor moves the mark: a short read followed by a full one used to
 * read as "it grew" and flag old WSL chats unread that had not run in days. The first
 * read after a launch only records the length, so a conversation that moved while the
 * app was closed is not flagged on startup either.
 */
export function transcriptGrowth(
  previous: number | undefined,
  length: number,
  complete: boolean
): { grew: boolean; mark: number | undefined } {
  if (!complete) return { grew: false, mark: previous }
  if (previous === undefined) return { grew: false, mark: length }
  return { grew: length > previous, mark: Math.max(previous, length) }
}

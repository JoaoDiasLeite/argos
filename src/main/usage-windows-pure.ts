/**
 * Pure helpers for the rolling usage windows (last hour, 5-hour session, last 7 days).
 *
 * The long history report is cached for hours, but a "last hour" figure read from such a
 * cache is wrong by construction. So the windows are kept apart: each transcript's recent
 * usage events are cached per file (validated by mtime + size, and read only from where
 * the last read stopped when the file just grew), and the windows are summed from those
 * events with the clock of the request, every time.
 */

export const HOUR = 3600_000
export const SESSION = 5 * HOUR
export const WEEK = 7 * 24 * HOUR

/** One assistant response's usage, as far as the windows need it. */
export interface UsageEvent {
  ts: number
  costUsd: number
  tokens: number
  /** message id / request id / uuid; null when the line carries none (then never deduped). */
  key: string | null
}

export interface WindowTotals {
  costUsd: number
  tokens: number
}

export interface WindowSums {
  hour: WindowTotals
  session: WindowTotals
  week: WindowTotals
}

export function emptyWindows(): WindowSums {
  return {
    hour: { costUsd: 0, tokens: 0 },
    session: { costUsd: 0, tokens: 0 },
    week: { costUsd: 0, tokens: 0 }
  }
}

/**
 * Sum the windows at `now` from every file's events.
 *
 * Resume re-logs the same response in more than one place, so events are counted once per
 * key across all files. The copy with the earliest timestamp is the one counted: that is
 * when the response was made, and it makes the result independent of the order the files
 * (or the lines in them) were read in. Bounds are inclusive, and a timestamp ahead of the
 * clock (skew) counts in every window, as the sweep always did.
 */
export function windowsFrom(files: Iterable<readonly UsageEvent[]>, now: number): WindowSums {
  const byKey = new Map<string, UsageEvent>()
  const keyless: UsageEvent[] = []
  for (const events of files) {
    for (const e of events) {
      if (!e.ts) continue
      if (e.key === null) {
        keyless.push(e)
        continue
      }
      const prev = byKey.get(e.key)
      if (!prev || e.ts < prev.ts) byKey.set(e.key, e)
    }
  }
  const win = emptyWindows()
  const add = (e: UsageEvent): void => {
    const age = now - e.ts
    if (age <= HOUR) {
      win.hour.costUsd += e.costUsd
      win.hour.tokens += e.tokens
    }
    if (age <= SESSION) {
      win.session.costUsd += e.costUsd
      win.session.tokens += e.tokens
    }
    if (age <= WEEK) {
      win.week.costUsd += e.costUsd
      win.week.tokens += e.tokens
    }
  }
  for (const e of byKey.values()) add(e)
  for (const e of keyless) add(e)
  return win
}

/** Drop events no window can reach any more. The clock only moves on, so they never come back. */
export function pruneEvents(events: UsageEvent[], now: number): UsageEvent[] {
  const from = now - WEEK
  return events.every((e) => e.ts >= from) ? events : events.filter((e) => e.ts >= from)
}

/** What one transcript contributed, and where its last read stopped. */
export interface FileWindowState {
  mtimeMs: number
  size: number
  /** Byte offset just past the last complete line read. */
  consumed: number
  /** The bytes just before `consumed` (base64), to tell a file that grew from one rewritten. */
  tail: string
  /** Events from complete lines. */
  events: UsageEvent[]
  /** Events from a last line with no newline yet: read again with whatever follows it. */
  pending: UsageEvent[]
}

/** How many bytes before the read offset are compared to accept a file as appended to. */
export const TAIL_CHECK_BYTES = 64

export type ReadPlan =
  | { kind: 'skip' } // untouched for longer than the widest window: nothing in it can count
  | { kind: 'keep' } // same stamp as when it was read
  | { kind: 'append'; from: number } // grew: read from `from`, if the tail bytes still match
  | { kind: 'full' }

export function planRead(
  prev: FileWindowState | undefined,
  stat: { mtimeMs: number; size: number },
  now: number
): ReadPlan {
  // A transcript's lines are written before its mtime, so a file last written more than a
  // week ago holds no event inside any window.
  if (stat.mtimeMs < now - WEEK) return { kind: 'skip' }
  if (!prev) return { kind: 'full' }
  if (prev.mtimeMs === stat.mtimeMs && prev.size === stat.size) return { kind: 'keep' }
  if (prev.consumed > 0 && stat.size >= prev.consumed) return { kind: 'append', from: prev.consumed }
  return { kind: 'full' }
}

/**
 * The complete lines at the start of `buf` (each ended by "\n"), and how many bytes they
 * span. A trailing fragment is left for the caller to carry into the next chunk. Splitting
 * on the newline byte is safe in UTF-8: no multi-byte character contains it.
 */
export function takeLines(buf: Buffer): { lines: string[]; used: number } {
  const last = buf.lastIndexOf(0x0a)
  if (last < 0) return { lines: [], used: 0 }
  const lines = buf
    .subarray(0, last)
    .toString('utf-8')
    .split('\n')
    .map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l))
  return { lines, used: last + 1 }
}

/** Whether the windows' file check is due again (see WINDOWS_CHECK_MS in claude-data.ts). */
export function windowsCheckDue(lastCheckAt: number, now: number, intervalMs: number): boolean {
  return lastCheckAt === 0 || now - lastCheckAt >= intervalMs || now < lastCheckAt
}

function isEvent(v: unknown): v is UsageEvent {
  if (!v || typeof v !== 'object') return false
  const e = v as Record<string, unknown>
  return (
    typeof e.ts === 'number' &&
    typeof e.costUsd === 'number' &&
    typeof e.tokens === 'number' &&
    (e.key === null || typeof e.key === 'string')
  )
}

/**
 * Read back the persisted per-file states, kept so the first visit after a restart does not
 * have to read a week of transcripts again. Anything malformed is dropped: the file it
 * belonged to is simply read again.
 */
export function parseWindowStates(raw: unknown, version: number | string): Map<string, FileWindowState> {
  const out = new Map<string, FileWindowState>()
  if (!raw || typeof raw !== 'object') return out
  const r = raw as { v?: unknown; files?: unknown }
  if (r.v !== version || !r.files || typeof r.files !== 'object') return out
  for (const [file, s] of Object.entries(r.files as Record<string, unknown>)) {
    if (!s || typeof s !== 'object') continue
    const st = s as Record<string, unknown>
    if (
      typeof st.mtimeMs !== 'number' ||
      typeof st.size !== 'number' ||
      typeof st.consumed !== 'number' ||
      typeof st.tail !== 'string' ||
      !Array.isArray(st.events) ||
      !Array.isArray(st.pending) ||
      !st.events.every(isEvent) ||
      !st.pending.every(isEvent)
    )
      continue
    out.set(file, {
      mtimeMs: st.mtimeMs,
      size: st.size,
      consumed: st.consumed,
      tail: st.tail,
      events: st.events as UsageEvent[],
      pending: st.pending as UsageEvent[]
    })
  }
  return out
}

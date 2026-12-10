/**
 * What a transcript search remembers between queries, and which sweeps a new query
 * makes pointless.
 *
 * Searching reads every transcript, and typing produces a run of queries ("bu",
 * "buil", "build") that each want the same files. Two facts make most of those reads
 * avoidable while a file is unchanged (same mtime and size, see StatCache):
 *  - the same query gives the same answer, so it is kept;
 *  - a file with no hit for one query has no hit for any query that contains it, so
 *    the queries that found nothing are kept too. Both are compared lowercased, which
 *    is how the matcher compares them (collectMatches), so the containment is exact.
 *
 * Pure: no `fs`, no `electron`.
 */
import type { Matches } from './search-pure'
import { StatCache } from './transcript-cache-pure'

/** One transcript's answer to one query. */
export interface FileSearchResult {
  matches: Matches
  title: string
  model?: string
  updatedAt: number
}

/** The two search depths (see SearchScope in claude-data.ts) see different text. */
export type SearchDepth = 'prose' | 'all'

interface FileMemo {
  /** Lowercased queries that found nothing in this file, newest last. */
  absent: string[]
  /** Lowercased query → its answer, for the last few queries that found something. */
  found: Map<string, FileSearchResult>
}

const MAX_ABSENT = 32
const MAX_FOUND = 4

export type MemoLookup = { known: true; result: FileSearchResult | null } | { known: false }

export class SearchMemo {
  private readonly files: StatCache<FileMemo>

  constructor(maxFiles = 5000) {
    this.files = new StatCache<FileMemo>(maxFiles)
  }

  /** The answer for `query`, when this unchanged file has already given it or ruled it out. */
  lookup(depth: SearchDepth, file: string, mtimeMs: number, size: number, query: string): MemoLookup {
    const memo = this.files.get(key(depth, file), mtimeMs, size)
    if (!memo) return { known: false }
    const lower = query.toLowerCase()
    const found = memo.found.get(lower)
    if (found) return { known: true, result: found }
    if (memo.absent.some((a) => lower.includes(a))) return { known: true, result: null }
    return { known: false }
  }

  /** Keep a complete answer. A sweep that stopped part-way must not be passed in. */
  remember(
    depth: SearchDepth,
    file: string,
    mtimeMs: number,
    size: number,
    query: string,
    result: FileSearchResult | null
  ): void {
    const k = key(depth, file)
    const memo: FileMemo = this.files.get(k, mtimeMs, size) ?? { absent: [], found: new Map() }
    const lower = query.toLowerCase()
    if (result) {
      memo.found.delete(lower)
      memo.found.set(lower, result)
      while (memo.found.size > MAX_FOUND) {
        const oldest = memo.found.keys().next().value
        if (oldest === undefined) break
        memo.found.delete(oldest)
      }
    } else if (!memo.absent.includes(lower)) {
      memo.absent.push(lower)
      if (memo.absent.length > MAX_ABSENT) memo.absent.shift()
    }
    this.files.set(k, mtimeMs, size, memo)
  }

  clear(): void {
    this.files.clear()
  }
}

function key(depth: SearchDepth, file: string): string {
  return `${depth}\u0000${file}`
}

/** A sweep in progress; the sweep checks `cancelled` between files and between lines. */
export interface SearchRun {
  readonly lane: string
  readonly query: string
  cancelled: boolean
}

/**
 * The sweeps in flight, so a newer query stops the ones it replaces.
 *
 * A lane is one search box. In the global lane every new query replaces the last. In a
 * project's lane the renderer sends one search per member folder at once, all with the
 * same query, so there only a different query replaces a sweep: the siblings of one
 * query must not cancel each other.
 */
export class SearchRuns {
  private readonly live = new Set<SearchRun>()

  start(lane: string, query: string, siblingsShareQuery: boolean): SearchRun {
    const lower = query.toLowerCase()
    for (const r of this.live) {
      if (r.lane !== lane) continue
      if (siblingsShareQuery && r.query === lower) continue
      r.cancelled = true
    }
    const run: SearchRun = { lane, query: lower, cancelled: false }
    this.live.add(run)
    return run
  }

  end(run: SearchRun): void {
    this.live.delete(run)
  }
}

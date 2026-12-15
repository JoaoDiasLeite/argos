/**
 * A compact, saved signature of what each transcript can match, so a search can pass over
 * the transcripts that cannot contain the query without reading them.
 *
 * What it is taken of: exactly the text a hit is decided on. A search matches a query
 * against each segment of an entry (`searchableSegments` for a search across everything,
 * `proseSegments` inside one project), both lowercased (see collectMatches). A query that
 * matches is therefore a substring of one lowercased segment, and every three-character
 * window of it is a window of that segment. So a transcript keeps one filter per depth,
 * holding the windows of that depth's segments, and a filter missing one of the query's
 * windows proves the transcript has no hit at that depth. The filter can say "maybe"
 * wrongly, never "no": a transcript it lets through is read and searched as before.
 * Metadata, thinking, reminders, images and the copy of a tool's output an entry carries
 * outside its segments never reach the filter, which keeps it small and selective.
 *
 * A window is three UTF-16 code units, each folded to one of 64 symbols (letters and
 * digits keep their own); the query is folded the same way, so folding only adds false
 * "maybe"s. The 2^18 possible windows set one bit each in a filter that starts at 2^18
 * bits and is folded in half while it stays sparse enough.
 *
 * It never holds the text: only bits, each shared by many windows, with no order.
 *
 * Pure: no `fs`, no `electron`.
 */

/** The file in userData. It holds no conversation text, and never travels in a profile export. */
export const SEARCH_INDEX_FILE = 'search-index.bin'
/** Where an earlier build kept a larger index of another shape: removed when this one loads. */
export const LEGACY_SEARCH_INDEX_FILES = ['search-index.json'] as const

/** Bumped when the saved shape, the folding of characters or the hashing changes. */
export const SEARCH_INDEX_FORMAT = 2

/** The saved index is kept below this; the transcripts least recently written go first. */
export const MAX_SEARCH_INDEX_BYTES = 64 * 1024 * 1024

/** Filter size bounds, in bytes, both powers of two. */
export const MIN_FILTER_BYTES = 64
export const MAX_FILTER_BYTES = (1 << 18) / 8
/** A filter is folded while it stays at most this full: an absent window then reads as
 *  present at most this often, and a query usually has several absent windows. */
export const MAX_FILL = 0.25

const WINDOW_MASK = (1 << 18) - 1

/** The symbol (0 to 63) of each lowercased ASCII code unit. */
const ASCII_SYMBOL = (() => {
  const t = new Uint8Array(128)
  for (let c = 0; c < 128; c++) {
    if (c >= 97 && c <= 122) t[c] = c - 97
    else if (c >= 48 && c <= 57) t[c] = 26 + c - 48
    else if (c === 32 || c === 9 || c === 10 || c === 13) t[c] = 36
    else t[c] = 37 + (c % 11)
  }
  return t
})()

function symbol(c: number): number {
  return c < 128 ? ASCII_SYMBOL[c] : 48 | (c & 15)
}

/** A window's bit in a filter of `mask + 1` bits. The length is a power of two and only
 *  low bits are kept, so folding a filter in half keeps every window it held. */
function bitOf(window: number, mask: number): number {
  return (Math.imul(window, 0x9e3779b1) >>> 14) & mask
}

/** Set the bit of every window of `lower` in `a`, and in `b` when given (full-size filters). */
function addWindows(lower: string, a: Uint8Array, b: Uint8Array | null): void {
  let w = 0
  for (let i = 0; i < lower.length; i++) {
    w = ((w << 6) | symbol(lower.charCodeAt(i))) & WINDOW_MASK
    if (i < 2) continue
    const p = Math.imul(w, 0x9e3779b1) >>> 14
    const byte = p >>> 3
    const bit = 1 << (p & 7)
    a[byte] |= bit
    if (b) b[byte] |= bit
  }
}

/** One filter per search depth (see SearchDepth in search-cache-pure.ts). */
export interface Signature {
  all: Uint8Array
  prose: Uint8Array
}

/** The two filters of one transcript, filled entry by entry while it is read. */
export class SignatureBuilder {
  private readonly all = new Uint8Array(MAX_FILTER_BYTES)
  private readonly prose = new Uint8Array(MAX_FILTER_BYTES)

  /** One entry: the segments of each depth, exactly as the search would match them. */
  addEntry(all: ReadonlyArray<{ text: string }>, prose: ReadonlyArray<{ text: string }>): void {
    for (const s of all) {
      if (!s.text) continue
      // Most prose is the same text at both depths: windowed once, into both filters.
      const shared = prose.some((p) => p.text === s.text)
      addWindows(s.text.toLowerCase(), this.all, shared ? this.prose : null)
    }
    for (const p of prose) {
      if (!p.text || all.some((s) => s.text === p.text)) continue
      addWindows(p.text.toLowerCase(), this.prose, null)
    }
  }

  signature(): Signature {
    return { all: shrink(this.all), prose: shrink(this.prose) }
  }
}

/** The filter folded in half as long as it stays sparse enough. */
function shrink(bits: Uint8Array): Uint8Array {
  let cur = bits
  while (cur.length > MIN_FILTER_BYTES) {
    const half = fold(cur)
    if (ones(half) > MAX_FILL * half.length * 8) break
    cur = half
  }
  return cur === bits ? bits.slice() : cur
}

/** The filter at half its length: each bit is set if either of the two it stands for was. */
function fold(bits: Uint8Array): Uint8Array {
  const half = bits.length / 2
  const out = bits.slice(0, half)
  for (let i = 0; i < half; i++) out[i] |= bits[i + half]
  return out
}

const POPCOUNT = Uint8Array.from({ length: 256 }, (_, i) => {
  let c = 0
  for (let x = i; x; x >>= 1) c += x & 1
  return c
})

function ones(bits: Uint8Array): number {
  let n = 0
  for (let i = 0; i < bits.length; i++) n += POPCOUNT[bits[i]]
  return n
}

/**
 * The windows of a query, when a signature may decide it; null for a query shorter than
 * one window. `query` is what the search matches, before lowercasing.
 */
export function queryWindows(query: string): number[] | null {
  const lower = query.toLowerCase()
  if (lower.length < 3) return null
  const out = new Set<number>()
  let w = 0
  for (let i = 0; i < lower.length; i++) {
    w = ((w << 6) | symbol(lower.charCodeAt(i))) & WINDOW_MASK
    if (i >= 2) out.add(w)
  }
  return [...out]
}

/** False only when the transcript certainly has no segment holding every window. */
export function mayContain(bits: Uint8Array, windows: readonly number[]): boolean {
  const mask = bits.length * 8 - 1
  for (const w of windows) {
    const p = bitOf(w, mask)
    if ((bits[p >>> 3] & (1 << (p & 7))) === 0) return false
  }
  return true
}

// ─── Saved form ──────────────────────────────────────────────────────────────
//
// Binary, the bits as they are. Little-endian: "ASIX", u32 format, u32 length of the app
// version, the app version (UTF-8), u32 entry count; then per entry: u16 path length, the
// path (UTF-8), f64 mtimeMs, f64 size, u8 log2 of the `all` filter's bytes, u8 the same for
// `prose`, then both filters.

const MAGIC = 0x58495341 // "ASIX"
const MAX_PATH_BYTES = 8192
const MIN_LOG2 = Math.log2(MIN_FILTER_BYTES)
const MAX_LOG2 = Math.log2(MAX_FILTER_BYTES)

export type SavedSignature = readonly [file: string, mtimeMs: number, size: number, sig: Signature]

/** What one entry takes in the saved file (and about what it takes in memory). */
export function entryBytes(file: string, sig: Signature): number {
  return 2 + Buffer.byteLength(file, 'utf-8') + 16 + 2 + sig.all.length + sig.prose.length
}

/**
 * The saved entries. A file that does not hold up yields nothing: another format or app
 * version, cut short, with lengths that do not add up, or a filter of a size the builder
 * never makes (it would test the wrong bits, and could then say "no" wrongly).
 */
export function parseSearchIndex(buf: Uint8Array, appVersion: string): SavedSignature[] {
  const b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength)
  try {
    let at = 0
    const need = (n: number): void => {
      if (at + n > b.length) throw new Error('short')
    }
    need(12)
    if (b.readUInt32LE(0) !== MAGIC || b.readUInt32LE(4) !== SEARCH_INDEX_FORMAT) return []
    const appLen = b.readUInt32LE(8)
    at = 12
    need(appLen)
    if (b.toString('utf-8', at, at + appLen) !== appVersion) return []
    at += appLen
    need(4)
    const count = b.readUInt32LE(at)
    at += 4
    const out: SavedSignature[] = []
    for (let i = 0; i < count; i++) {
      need(2)
      const pathLen = b.readUInt16LE(at)
      at += 2
      if (!pathLen || pathLen > MAX_PATH_BYTES) return []
      need(pathLen + 18)
      const file = b.toString('utf-8', at, at + pathLen)
      at += pathLen
      const mtimeMs = b.readDoubleLE(at)
      const size = b.readDoubleLE(at + 8)
      const allLog2 = b[at + 16]
      const proseLog2 = b[at + 17]
      at += 18
      if (!Number.isFinite(mtimeMs) || !Number.isFinite(size) || size < 0) return []
      if (allLog2 < MIN_LOG2 || allLog2 > MAX_LOG2 || proseLog2 < MIN_LOG2 || proseLog2 > MAX_LOG2) return []
      const allLen = 1 << allLog2
      const proseLen = 1 << proseLog2
      need(allLen + proseLen)
      const all = b.slice(at, at + allLen)
      at += allLen
      const prose = b.slice(at, at + proseLen)
      at += proseLen
      out.push([file, mtimeMs, size, { all: new Uint8Array(all), prose: new Uint8Array(prose) }])
    }
    return at === b.length ? out : []
  } catch {
    return []
  }
}

/**
 * The bytes to save, at most `maxBytes`: while larger, the entries of the transcripts least
 * recently written go first (a search looks at every transcript, so how recently an entry
 * was used says nothing; how recent the conversation is does).
 */
export function searchIndexBytes(
  appVersion: string,
  entries: ReadonlyArray<SavedSignature>,
  maxBytes: number = MAX_SEARCH_INDEX_BYTES
): Buffer {
  const app = Buffer.from(appVersion, 'utf-8')
  let total = 16 + app.length
  for (const [file, , , sig] of entries) total += entryBytes(file, sig)
  let kept: ReadonlyArray<SavedSignature> = entries
  if (total > maxBytes) {
    const drop = new Set<SavedSignature>()
    for (const e of [...entries].sort((x, y) => x[1] - y[1])) {
      if (total <= maxBytes) break
      drop.add(e)
      total -= entryBytes(e[0], e[3])
    }
    kept = entries.filter((e) => !drop.has(e))
  }
  const buf = Buffer.alloc(total)
  let at = buf.writeUInt32LE(MAGIC, 0)
  at = buf.writeUInt32LE(SEARCH_INDEX_FORMAT, at)
  at = buf.writeUInt32LE(app.length, at)
  at += app.copy(buf, at)
  at = buf.writeUInt32LE(kept.length, at)
  for (const [file, mtimeMs, size, sig] of kept) {
    at = buf.writeUInt16LE(Buffer.byteLength(file, 'utf-8'), at)
    at += buf.write(file, at, 'utf-8')
    at = buf.writeDoubleLE(mtimeMs, at)
    at = buf.writeDoubleLE(size, at)
    buf[at++] = Math.log2(sig.all.length)
    buf[at++] = Math.log2(sig.prose.length)
    buf.set(sig.all, at)
    at += sig.all.length
    buf.set(sig.prose, at)
    at += sig.prose.length
  }
  return buf
}

/**
 * The signatures held in memory, keyed by transcript and valid for one stamp (mtime and
 * size), within a byte budget that drops the transcripts least recently written first.
 */
export class SignatureStore {
  private readonly map = new Map<string, { mtimeMs: number; size: number; sig: Signature; bytes: number }>()
  private total = 0
  private oldest: number | null = null

  constructor(
    private readonly maxBytes: number = MAX_SEARCH_INDEX_BYTES,
    private readonly onChange?: () => void
  ) {}

  /** The signature, when it was taken of the file as it is now. */
  get(file: string, mtimeMs: number, size: number): Signature | undefined {
    const hit = this.map.get(file)
    if (!hit) return undefined
    if (hit.mtimeMs !== mtimeMs || hit.size !== size) {
      this.remove(file)
      this.onChange?.()
      return undefined
    }
    return hit.sig
  }

  /**
   * Whether a signature for a transcript written at `mtimeMs` would be kept. Once the
   * budget is spent, one older than everything kept would be dropped at once: building it
   * is wasted work, and that transcript is read as it was before there was an index.
   */
  wouldKeep(mtimeMs: number): boolean {
    if (this.total < this.maxBytes) return true
    return mtimeMs > this.oldestMtime()
  }

  set(file: string, mtimeMs: number, size: number, sig: Signature): void {
    this.remove(file)
    const bytes = entryBytes(file, sig)
    this.map.set(file, { mtimeMs, size, sig, bytes })
    this.total += bytes
    this.oldest = null
    this.trim()
    this.onChange?.()
  }

  /** Drop every entry whose file `gone` says no longer exists. */
  prune(gone: (file: string) => boolean): void {
    let dropped = false
    for (const file of [...this.map.keys()]) {
      if (gone(file)) {
        this.remove(file)
        dropped = true
      }
    }
    if (dropped) this.onChange?.()
  }

  /** Take back what an earlier run saved; an entry already here is newer and stays. */
  hydrate(entries: ReadonlyArray<SavedSignature>): void {
    for (const [file, mtimeMs, size, sig] of entries) {
      if (this.map.has(file)) continue
      const bytes = entryBytes(file, sig)
      this.map.set(file, { mtimeMs, size, sig, bytes })
      this.total += bytes
    }
    this.oldest = null
    this.trim()
  }

  entries(): SavedSignature[] {
    return [...this.map].map(([file, e]) => [file, e.mtimeMs, e.size, e.sig] as const)
  }

  get size(): number {
    return this.map.size
  }

  get bytes(): number {
    return this.total
  }

  clear(): void {
    const had = this.map.size > 0
    this.map.clear()
    this.total = 0
    this.oldest = null
    if (had) this.onChange?.()
  }

  private remove(file: string): void {
    const e = this.map.get(file)
    if (!e) return
    this.map.delete(file)
    this.total -= e.bytes
    if (this.oldest !== null && e.mtimeMs <= this.oldest) this.oldest = null
  }

  private oldestMtime(): number {
    if (this.oldest === null) {
      let min = Infinity
      for (const e of this.map.values()) if (e.mtimeMs < min) min = e.mtimeMs
      this.oldest = min
    }
    return this.oldest
  }

  private trim(): void {
    while (this.total > this.maxBytes && this.map.size) {
      let victim: string | null = null
      let min = Infinity
      for (const [file, e] of this.map) {
        if (e.mtimeMs < min) {
          min = e.mtimeMs
          victim = file
        }
      }
      if (victim === null) break
      this.remove(victim)
    }
  }
}

/**
 * Whether a saved entry belongs to a project folder that a listing of `projectsDir`, which
 * just succeeded, no longer has. (A file gone from a folder that is still there is
 * `goneFrom`'s case.)
 */
export function inGoneProject(file: string, projectsDir: string, present: ReadonlySet<string>, sep: string): boolean {
  const prefix = projectsDir.endsWith(sep) ? projectsDir : projectsDir + sep
  if (!file.startsWith(prefix)) return false
  const rest = file.slice(prefix.length)
  const cut = rest.indexOf(sep)
  if (cut <= 0) return false
  return !present.has(rest.slice(0, cut))
}

/**
 * A compact, saved signature of what each transcript can match, so a search can pass over
 * the transcripts that cannot contain the query without reading them.
 *
 * The signature is a Bloom filter of the three-character windows of the transcript's lines,
 * lowercased. It never holds the text itself: only bits, each set by several windows, with
 * no order and no way back to the words.
 *
 * Why the raw line: a search with a query that `rawPrefilterable` accepts only looks at a
 * line whose raw form, lowercased, contains the lowercased query (see searchOneSession).
 * So every window of such a query is a window of some raw line of any transcript that
 * matches it, and a filter missing one of them proves the transcript has no hit. A filter
 * can only say "maybe" wrongly, never "no": a transcript it lets through is read and
 * searched exactly as before. Queries the raw test cannot be used for (a quote, a
 * backslash, a newline or a tab, which the JSON line holds escaped), and queries shorter
 * than one window, are never decided here.
 *
 * Pure: no `fs`, no `electron`.
 */
import { rawPrefilterable } from './search-pure'

/** The file in userData. It holds no conversation text, and never travels in a profile export. */
export const SEARCH_INDEX_FILE = 'search-index.json'

/** Bumped when the saved shape or the hashing changes. The app version is checked too. */
export const SEARCH_INDEX_FORMAT = 1

/** The saved index is kept below this; the transcripts least recently written go first. */
export const MAX_SEARCH_INDEX_BYTES = 32 * 1024 * 1024

/** Bit positions per window. */
export const HASHES = 3
/** A filter is folded down while it keeps at least this many bits per distinct window:
 *  then between 10 and 20, so a window that is absent reads as present 1 to 3% of the time. */
const BITS_PER_WINDOW = 10
/** Filter size bounds, in bytes, both powers of two: a short transcript still gets a
 *  usable filter, and one huge transcript cannot take a large share of the index. */
export const MIN_FILTER_BYTES = 64
export const MAX_FILTER_BYTES = 256 * 1024
/** A filter fuller than this says "maybe" to too much to be worth keeping: the
 *  transcript has more distinct windows than the largest filter holds well, and is
 *  simply always read. */
export const MAX_FILL = 0.5

const WINDOW = 3

/** A transcript's filter: `k` bit positions per window, in `bits` (a power of two long). */
export interface Signature {
  k: number
  bits: Uint8Array
}

/** A window of three UTF-16 code units, hashed to 32 bits. */
function windowHash(a: number, b: number, c: number): number {
  let h = Math.imul(a, 0x9e3779b1) ^ Math.imul(b + 0x7f4a7c15, 0x85ebca77) ^ Math.imul(c + 0x165667b1, 0xc2b2ae3d)
  h ^= h >>> 15
  h = Math.imul(h, 0x2c1b3c6d)
  h ^= h >>> 12
  h = Math.imul(h, 0x297a2d39)
  h ^= h >>> 15
  return h
}

/**
 * Bit `i` of a window's `HASHES` (double hashing), in a filter of `mask + 1` bits. The
 * filter's length is a power of two, so the position in a filter folded to half its length
 * is the position in the whole with its top bit dropped: folding keeps every window.
 */
function bitOf(h: number, i: number, mask: number): number {
  const h2 = ((h >>> 16) | (h << 16)) | 1
  return (h + Math.imul(i, h2)) & mask
}

function nextPow2(n: number): number {
  let p = 1
  while (p < n) p *= 2
  return p
}

/**
 * The windows of one transcript, gathered line by line while it is read, straight into a
 * filter sized from the file (a transcript of `n` bytes has at most `n` distinct windows,
 * so 16 bits a byte is room enough), then folded down to fit what it actually holds.
 */
export class TrigramCollector {
  private readonly bits: Uint8Array
  private readonly mask: number

  constructor(fileBytes: number) {
    const bytes = Math.min(MAX_FILTER_BYTES, Math.max(MIN_FILTER_BYTES, nextPow2(fileBytes * 2)))
    this.bits = new Uint8Array(bytes)
    this.mask = bytes * 8 - 1
  }

  /** One line, already lowercased the way the search lowercases it. */
  addLine(lower: string): void {
    const n = lower.length
    if (n < WINDOW) return
    const bits = this.bits
    const mask = this.mask
    let a = lower.charCodeAt(0)
    let b = lower.charCodeAt(1)
    for (let i = 2; i < n; i++) {
      const c = lower.charCodeAt(i)
      const h = windowHash(a, b, c)
      for (let j = 0; j < HASHES; j++) {
        const p = bitOf(h, j, mask)
        bits[p >>> 3] |= 1 << (p & 7)
      }
      a = b
      b = c
    }
  }

  /** The filter, or null when the transcript holds too many distinct windows to be worth one. */
  signature(): Signature | null {
    let bits = this.bits
    // How many distinct windows went in, from how full the filter is (linear counting).
    const fill = ones(bits) / (bits.length * 8)
    if (fill >= 1) return null
    const windows = (-(bits.length * 8) / HASHES) * Math.log(1 - fill)
    while (bits.length > MIN_FILTER_BYTES && (bits.length / 2) * 8 >= windows * BITS_PER_WINDOW) {
      bits = fold(bits)
    }
    if (ones(bits) / (bits.length * 8) > MAX_FILL) return null
    return { k: HASHES, bits: bits === this.bits ? bits.slice() : bits }
  }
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
 * The windows of a query, hashed, when a signature may decide it; null when it may not
 * (too short, or a query the raw-line test is not used for). `query` is what the search
 * matches, before lowercasing.
 */
export function queryWindows(query: string): number[] | null {
  if (!rawPrefilterable(query)) return null
  const lower = query.toLowerCase()
  if (lower.length < WINDOW) return null
  const out = new Set<number>()
  for (let i = 2; i < lower.length; i++) {
    out.add(windowHash(lower.charCodeAt(i - 2), lower.charCodeAt(i - 1), lower.charCodeAt(i)))
  }
  return [...out]
}

/** False only when the transcript certainly has no line holding every window. */
export function mayContain(sig: Signature, windows: readonly number[]): boolean {
  const mask = sig.bits.length * 8 - 1
  for (const h of windows) {
    for (let j = 0; j < sig.k; j++) {
      const p = bitOf(h, j, mask)
      if ((sig.bits[p >>> 3] & (1 << (p & 7))) === 0) return false
    }
  }
  return true
}

// ─── Saved form ──────────────────────────────────────────────────────────────

/** One entry as saved: the transcript, the stamp its signature is valid for, and the filter. */
export type SavedSignature = [file: string, mtimeMs: number, size: number, k: number, bits: string]

const MAX_PATH = 4096

/** About what one entry costs in the saved text, for the in-memory cap. */
export function entryBytes(file: string, sig: Signature): number {
  return Math.ceil(sig.bits.length / 3) * 4 + Buffer.byteLength(file, 'utf-8') + 64
}

function readSaved(raw: unknown): [string, number, number, Signature] | null {
  if (!Array.isArray(raw) || raw.length !== 5) return null
  const [file, mtimeMs, size, k, b64] = raw
  if (typeof file !== 'string' || !file || file.length > MAX_PATH) return null
  if (typeof mtimeMs !== 'number' || !Number.isFinite(mtimeMs)) return null
  if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) return null
  if (k !== HASHES) return null
  if (typeof b64 !== 'string' || b64.length > Math.ceil(MAX_FILTER_BYTES / 3) * 4) return null
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64) || b64.length % 4 !== 0) return null
  const bits = new Uint8Array(Buffer.from(b64, 'base64'))
  // A filter of another length than the writer made would test the wrong bits, and could
  // then say "no" for a window that is there. Only the lengths a collector makes are taken.
  if (bits.length < MIN_FILTER_BYTES || bits.length > MAX_FILTER_BYTES) return null
  if (bits.length & (bits.length - 1)) return null
  if (Math.ceil(bits.length / 3) * 4 !== b64.length) return null
  return [file, mtimeMs, size, { k, bits }]
}

/**
 * The saved entries, least recently used first. Anything that does not hold up yields
 * nothing: text that is not JSON, another format or app version, a malformed entry.
 */
export function parseSearchIndex(text: string, appVersion: string): [string, number, number, Signature][] {
  let doc: unknown
  try {
    doc = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)
  } catch {
    return []
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return []
  const d = doc as Record<string, unknown>
  if (d.v !== SEARCH_INDEX_FORMAT || d.app !== appVersion || !Array.isArray(d.entries)) return []
  const out: [string, number, number, Signature][] = []
  for (const raw of d.entries) {
    const e = readSaved(raw)
    if (e) out.push(e)
  }
  return out
}

/**
 * The text to save, at most `maxBytes`: while it is larger, the entries of the transcripts
 * least recently written go first (a search looks at every transcript, so how recently an
 * entry was used says nothing; how recent the conversation is does).
 */
export function searchIndexText(
  appVersion: string,
  entries: ReadonlyArray<readonly [file: string, mtimeMs: number, size: number, sig: Signature]>,
  maxBytes: number = MAX_SEARCH_INDEX_BYTES
): string {
  let saved: SavedSignature[] = entries.map(([file, mtimeMs, size, sig]) => [
    file,
    mtimeMs,
    size,
    sig.k,
    Buffer.from(sig.bits.buffer, sig.bits.byteOffset, sig.bits.byteLength).toString('base64')
  ])
  const serialize = (): string => JSON.stringify({ v: SEARCH_INDEX_FORMAT, app: appVersion, entries: saved })
  let text = serialize()
  if (Buffer.byteLength(text, 'utf-8') <= maxBytes) return text
  const byAge = [...saved].sort((a, b) => a[1] - b[1])
  let bytes = Buffer.byteLength(text, 'utf-8')
  const drop = new Set<SavedSignature>()
  for (const e of byAge) {
    if (bytes <= maxBytes) break
    drop.add(e)
    bytes -= Buffer.byteLength(JSON.stringify(e), 'utf-8') + 1
  }
  saved = saved.filter((e) => !drop.has(e))
  text = serialize()
  return text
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
   * Whether a signature for a transcript written at `mtimeMs` would be kept. When the
   * budget is spent and it is older than everything kept, building it is wasted work.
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
  hydrate(entries: ReadonlyArray<readonly [file: string, mtimeMs: number, size: number, sig: Signature]>): void {
    for (const [file, mtimeMs, size, sig] of entries) {
      if (this.map.has(file)) continue
      const bytes = entryBytes(file, sig)
      this.map.set(file, { mtimeMs, size, sig, bytes })
      this.total += bytes
    }
    this.oldest = null
    this.trim()
  }

  entries(): [file: string, mtimeMs: number, size: number, sig: Signature][] {
    return [...this.map].map(([file, e]) => [file, e.mtimeMs, e.size, e.sig])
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

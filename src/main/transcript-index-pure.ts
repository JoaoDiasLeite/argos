/**
 * The on-disk form of the per-transcript caches (see StatCache), so what a listing learned
 * about an unchanged transcript survives a restart instead of costing a full read again.
 *
 * Everything here is about trusting the file as little as possible: it is a cache, so a
 * copy that is unreadable, from another format or another build of the app, or carries
 * an entry of the wrong shape is dropped (whole or in part) and rebuilt from the
 * transcripts, never reported as an error. Pure: no `fs`, no `electron`.
 */

/** The file in userData. It holds titles and previews of conversations, and never travels
 *  in a profile export. */
export const TRANSCRIPT_INDEX_FILE = 'transcript-index.json'

/** Bumped when the saved shape changes. The app version is checked too (see parseIndex). */
export const TRANSCRIPT_INDEX_FORMAT = 2

/** A saved copy larger than this is not read at all; the entry caps keep a real one far below. */
export const MAX_INDEX_BYTES = 16 * 1024 * 1024

/** Longest string a saved value may hold, and most items in a saved list. The values kept
 *  (a title, a 160-character preview, a model name, tags, a folder) never come near; an
 *  entry that does is not something this app wrote, and is dropped. */
export const MAX_SAVED_TEXT = 4096
export const MAX_SAVED_ITEMS = 256

/** One cache entry as saved: the file, the stamp it was valid for, and the value. */
export type SavedEntry<V = unknown> = [file: string, mtimeMs: number, size: number, value: V]

/** What a field of a saved value must be. `?` allows it to be absent. */
export type FieldKind = 'string' | 'number' | 'string?' | 'string[]' | ListKind
/** A list of values that each have the shape `listOf` names. */
export interface ListKind {
  readonly listOf: FieldSpec
}
export type FieldSpec = Readonly<Record<string, FieldKind>>
/** The spec of a value type, naming every one of its fields, so a field added to the type
 *  cannot be forgotten here (and come back missing after a restart). */
export type FieldsOf<V> = { readonly [K in keyof V]-?: FieldKind }

function okText(v: unknown): v is string {
  return typeof v === 'string' && v.length <= MAX_SAVED_TEXT
}

/**
 * The value, rebuilt with exactly the fields `spec` names, or null when any of them is
 * missing or of the wrong kind. Unknown fields are left behind rather than carried along.
 */
export function readValue(raw: unknown, spec: FieldSpec): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const src = raw as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const [field, kind] of Object.entries(spec)) {
    const v = src[field]
    if (typeof kind === 'object') {
      if (!Array.isArray(v) || v.length > MAX_SAVED_ITEMS) return null
      const items = v.map((item) => readValue(item, kind.listOf))
      if (items.includes(null)) return null
      out[field] = items
      continue
    }
    if (kind === 'string') {
      if (!okText(v)) return null
    } else if (kind === 'string?') {
      if (v !== undefined && !okText(v)) return null
    } else if (kind === 'number') {
      if (typeof v !== 'number' || !Number.isFinite(v)) return null
    } else {
      if (!Array.isArray(v) || v.length > MAX_SAVED_ITEMS || !v.every(okText)) return null
    }
    if (v !== undefined) out[field] = Array.isArray(v) ? [...v] : v
  }
  return out
}

function readEntry(raw: unknown, spec: FieldSpec): SavedEntry | null {
  if (!Array.isArray(raw) || raw.length !== 4) return null
  const [file, mtimeMs, size, value] = raw
  if (typeof file !== 'string' || !file || file.length > MAX_SAVED_TEXT) return null
  if (typeof mtimeMs !== 'number' || !Number.isFinite(mtimeMs)) return null
  if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) return null
  const v = readValue(value, spec)
  return v ? [file, mtimeMs, size, v] : null
}

/** One named cache: what its values look like and how many entries it keeps. */
export interface IndexCacheSpec {
  fields: FieldSpec
  max: number
}

/**
 * The saved entries per cache, least recently used first. Anything that does not hold up
 * yields nothing for that part: text that is not JSON, another format, another app
 * version (whose readers may derive a title or a preview differently), a cache this build
 * does not know, an entry of the wrong shape. A cache over its cap keeps its newest.
 */
export function parseIndex(
  text: string,
  appVersion: string,
  caches: Readonly<Record<string, IndexCacheSpec>>
): Record<string, SavedEntry[]> {
  const out: Record<string, SavedEntry[]> = {}
  let doc: unknown
  try {
    doc = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)
  } catch {
    return out
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return out
  const d = doc as Record<string, unknown>
  if (d.v !== TRANSCRIPT_INDEX_FORMAT || d.app !== appVersion) return out
  const saved = d.caches
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return out
  for (const [name, spec] of Object.entries(caches)) {
    const list = (saved as Record<string, unknown>)[name]
    if (!Array.isArray(list)) continue
    const entries: SavedEntry[] = []
    for (const raw of list) {
      const e = readEntry(raw, spec.fields)
      if (e) entries.push(e)
    }
    out[name] = entries.slice(-spec.max)
  }
  return out
}

/** The text of an index: compact, since it is only ever read back by parseIndex. */
export function serializeIndex(appVersion: string, caches: Readonly<Record<string, SavedEntry[]>>): string {
  return JSON.stringify({ v: TRANSCRIPT_INDEX_FORMAT, app: appVersion, caches })
}

/**
 * The text to save. Holds the same line as the reader: an entry parseIndex would refuse is
 * left out rather than written, and while the whole would be larger than the reader takes,
 * the least recently used tenth of every cache goes, so a saved index is always one that
 * loads.
 */
export function indexText(
  appVersion: string,
  caches: Readonly<Record<string, SavedEntry[]>>,
  specs: Readonly<Record<string, IndexCacheSpec>>,
  maxBytes: number = MAX_INDEX_BYTES
): string {
  let kept: Record<string, SavedEntry[]> = {}
  for (const [name, spec] of Object.entries(specs)) {
    const valid: SavedEntry[] = []
    for (const e of caches[name] ?? []) {
      const ok = readEntry(e, spec.fields)
      if (ok) valid.push(ok)
    }
    kept[name] = valid.slice(-spec.max)
  }
  let text = serializeIndex(appVersion, kept)
  while (Buffer.byteLength(text, 'utf-8') > maxBytes && Object.values(kept).some((l) => l.length)) {
    kept = Object.fromEntries(Object.entries(kept).map(([n, l]) => [n, l.slice(Math.ceil(l.length / 10))]))
    text = serializeIndex(appVersion, kept)
  }
  return text
}

/**
 * Whether a cached file is known to be gone: it sits in `dir` (directly, or anywhere
 * below it when `deep`) and a listing of `dir` that just succeeded did not find it.
 *
 * Only a listing can say a file is gone. Asking the disk about every saved entry instead
 * would wake a stopped WSL distro for each of its transcripts, and would read a distro
 * that is merely not running as every one of its transcripts being deleted.
 */
export function goneFrom(file: string, dir: string, present: ReadonlySet<string>, sep: string, deep = false): boolean {
  const prefix = dir.endsWith(sep) ? dir : dir + sep
  if (!file.startsWith(prefix)) return false
  if (!deep && file.slice(prefix.length).includes(sep)) return false
  return !present.has(file)
}

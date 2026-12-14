import * as fs from 'fs'
import { StatCache } from './transcript-cache-pure'
import { writePrivateFileAtomic, type PrivateFs } from './secret-files'
import {
  MAX_INDEX_BYTES,
  indexText,
  parseIndex,
  type FieldsOf,
  type IndexCacheSpec,
  type SavedEntry
} from './transcript-index-pure'

/**
 * The per-transcript caches that are also kept on disk, so the first listing after a
 * restart does not read every transcript again (see transcript-index-pure.ts for the
 * saved form and what is trusted of it).
 *
 * Nothing is read or written until `enableTranscriptIndex` names the file: the readers
 * register their caches at load, and stay plain in-memory caches wherever nothing turns
 * the index on (tests, and the readers used outside the app). No `electron` here, so the
 * Codex reader can keep its own caches in it.
 */

interface Registered {
  cache: StatCache<any>
  spec: IndexCacheSpec
}

const registered = new Map<string, Registered>()
let target: { file: string; appVersion: string } | null = null
let saveTimer: ReturnType<typeof setTimeout> | null = null

/** Changes are gathered for this long and written once: opening a project sets hundreds. */
const SAVE_DELAY_MS = 3000

/** A StatCache whose entries are saved with the index. `fields` is what a saved value
 *  must look like to be taken back (see readValue). */
export function persistedStatCache<V>(name: string, max: number, fields: FieldsOf<V>): StatCache<V> {
  const cache = new StatCache<V>(max, scheduleSave)
  registered.set(name, { cache, spec: { fields, max } })
  return cache
}

/**
 * Start keeping the registered caches in `file`, taking back what an earlier run saved
 * there. A missing, oversized, unreadable or outdated file is simply not taken back; it is
 * overwritten by the next save.
 */
export async function enableTranscriptIndex(file: string, appVersion: string): Promise<void> {
  target = { file, appVersion }
  let text: string | null = null
  try {
    const st = await fs.promises.stat(file)
    if (st.size <= MAX_INDEX_BYTES) text = await fs.promises.readFile(file, 'utf-8')
  } catch {
    // None yet, or unreadable: every transcript is simply read once.
  }
  if (text === null || target?.file !== file) return
  const specs: Record<string, IndexCacheSpec> = {}
  for (const [name, r] of registered) specs[name] = r.spec
  const saved = parseIndex(text, appVersion, specs)
  for (const [name, r] of registered) {
    const entries = saved[name]
    if (entries?.length) r.cache.hydrate(entries)
  }
}

/** Stop saving (tests). Pending changes are dropped, not written. */
export function disableTranscriptIndex(): void {
  target = null
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = null
}

function scheduleSave(): void {
  if (!target || saveTimer) return
  saveTimer = setTimeout(() => {
    saveTimer = null
    saveTranscriptIndex()
  }, SAVE_DELAY_MS)
  // Never what keeps the process alive: a save lost at quit only costs one more read.
  saveTimer.unref?.()
}

/** Write the index now. Exported for the tests; the app saves on its own after a change. */
export function saveTranscriptIndex(fsx?: PrivateFs): void {
  if (!target) return
  const caches: Record<string, SavedEntry[]> = {}
  const specs: Record<string, IndexCacheSpec> = {}
  for (const [name, r] of registered) {
    caches[name] = r.cache.entries()
    specs[name] = r.spec
  }
  try {
    // Private like the rest of userData: titles and previews are the user's words.
    writePrivateFileAtomic(target.file, indexText(target.appVersion, caches, specs), fsx)
  } catch (e) {
    console.warn('[argos] could not save the transcript index', e instanceof Error ? e.message : e)
  }
}

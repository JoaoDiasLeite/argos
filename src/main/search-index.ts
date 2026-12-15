import * as fs from 'fs'
import * as path from 'path'
import { writePrivateFileAtomic, type PrivateFs } from './secret-files'
import {
  LEGACY_SEARCH_INDEX_FILES,
  MAX_SEARCH_INDEX_BYTES,
  SignatureStore,
  parseSearchIndex,
  searchIndexBytes,
  type Signature
} from './search-index-pure'

/**
 * The transcript signatures a search consults before reading a transcript (see
 * search-index-pure.ts), kept on disk so they survive a restart.
 *
 * In memory only until `enableSearchIndex` names the file (tests, and the readers used
 * outside the app). The saved copy is read on the first search rather than at start-up:
 * nothing else needs it, and it can be megabytes. No `electron` here.
 */

const store = new SignatureStore(MAX_SEARCH_INDEX_BYTES, scheduleSave)
let target: { file: string; appVersion: string } | null = null
let loading: Promise<void> | null = null
let saveTimer: ReturnType<typeof setTimeout> | null = null

/** Changes are gathered for this long and written once. A first search over many
 *  transcripts sets hundreds over several seconds, and writing a full index takes the main
 *  process tens of milliseconds: once after the sweep, rather than during it. */
const SAVE_DELAY_MS = 10_000

/** Start keeping the signatures in `file`. Nothing is read until the first search. */
export function enableSearchIndex(file: string, appVersion: string): void {
  target = { file, appVersion }
  loading = null
}

/** Stop saving (tests). Pending changes are dropped, not written. */
export function disableSearchIndex(): void {
  target = null
  loading = null
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = null
}

/**
 * Take back what an earlier run saved, once. A missing, oversized, unreadable or outdated
 * file is simply not taken back; it is overwritten by the next save.
 */
export function searchIndexReady(): Promise<void> {
  if (!target) return Promise.resolve()
  if (!loading) {
    const { file, appVersion } = target
    loading = (async () => {
      // An earlier build's index, of another shape and far larger: never read again.
      for (const name of LEGACY_SEARCH_INDEX_FILES) {
        await fs.promises.unlink(path.join(path.dirname(file), name)).catch(() => undefined)
      }
      let data: Buffer | null = null
      try {
        const st = await fs.promises.stat(file)
        if (st.size <= MAX_SEARCH_INDEX_BYTES) data = await fs.promises.readFile(file)
      } catch {
        // None yet, or unreadable: every transcript is read once and gets its signature then.
      }
      if (data === null || target?.file !== file) return
      store.hydrate(parseSearchIndex(data, appVersion))
    })()
  }
  return loading
}

export function signatureFor(file: string, mtimeMs: number, size: number): Signature | undefined {
  return store.get(file, mtimeMs, size)
}

export function wouldKeepSignature(mtimeMs: number): boolean {
  return store.wouldKeep(mtimeMs)
}

export function rememberSignature(file: string, mtimeMs: number, size: number, sig: Signature): void {
  store.set(file, mtimeMs, size, sig)
}

export function pruneSignatures(gone: (file: string) => boolean): void {
  store.prune(gone)
}

/** Exported for the tests. */
export function clearSignatures(): void {
  store.clear()
}

function scheduleSave(): void {
  if (!target || saveTimer) return
  saveTimer = setTimeout(() => {
    saveTimer = null
    saveSearchIndex()
  }, SAVE_DELAY_MS)
  // Never what keeps the process alive: a save lost at quit only costs one more read.
  saveTimer.unref?.()
}

/** Write the index now. Exported for the tests; the app saves on its own after a change. */
export function saveSearchIndex(fsx?: PrivateFs): void {
  if (!target) return
  try {
    // Private like the rest of userData.
    writePrivateFileAtomic(target.file, searchIndexBytes(target.appVersion, store.entries()), fsx)
  } catch (e) {
    console.warn('[argos] could not save the search index', e instanceof Error ? e.message : e)
  }
}

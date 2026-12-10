import * as fs from 'fs'
import * as path from 'path'
import { getSources, resolveCodexFor, safeSessionPath, ClaudeSource } from './claude-data'
import { readEffectiveTags, writeSessionTags } from './tags'
import { countTags, normalizeTags } from './tags-pure'
import { getCodexSessionTags, setCodexSessionTags } from './store'
import { StatCache } from './transcript-cache-pure'
import { InFlight } from './usage-pure'

/**
 * Cross-source tag operations — everything that has to look at more than one
 * transcript. Split from tags.ts so the read/write primitives stay free of source
 * resolution (and of electron, so they can be tested against a real file).
 */

export interface TaggedSession {
  /**
   * The transcript carrying the tags, or null for a Codex conversation — whose tags
   * are in Argos's own store, not in its rollout (see store.ts). A rewrite branches
   * on exactly this, which is why it is a field and not a lookup.
   */
  file: string | null
  sourceId: string
  /** Empty for a Codex hit: its tags are addressed by session id alone, and no caller
   *  of this sweep uses the directory. */
  encodedDir: string
  sessionId: string
  tags: string[]
}

/** Every Codex conversation carrying `name`, from the store rather than from disk. */
function codexSessionsWithTag(name: string): TaggedSession[] {
  const hits: TaggedSession[] = []
  for (const [key, tags] of Object.entries(getCodexSessionTags())) {
    if (!tags.includes(name)) continue
    // `<sourceId>:<sessionId>`, and a source id can itself contain a colon
    // (`codex:<accountId>`), so the LAST one separates them — the session id is a uuid.
    const at = key.lastIndexOf(':')
    if (at === -1) continue
    hits.push({
      file: null,
      sourceId: key.slice(0, at),
      encodedDir: '',
      sessionId: key.slice(at + 1),
      tags
    })
  }
  return hits
}

/** Every directory that can hold a transcript, across every source. */
async function allSessionDirs(): Promise<{ src: ClaudeSource; dir: string; encodedDir: string }[]> {
  const out: { src: ClaudeSource; dir: string; encodedDir: string }[] = []
  for (const src of await getSources()) {
    let entries: fs.Dirent[]
    try {
      entries = await fs.promises.readdir(src.projectsDir, { withFileTypes: true })
    } catch {
      // A source whose projects dir is gone contributes nothing, and an offline WSL
      // distro looks exactly like this — so this failure is expected and skipped,
      // unlike the per-transcript read below.
      continue
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      out.push({ src, dir: path.join(src.projectsDir, entry.name), encodedDir: entry.name })
    }
  }
  return out
}

/**
 * Every session whose effective tag set carries `name`.
 *
 * One sweep serves all three vocabulary verbs — cascade delete, merge, and the count
 * the confirmations show. Three separate loops would eventually disagree about what
 * "the tag is applied" means, and the count that talks the user into a destructive
 * action has to be the same one that action uses.
 */
export async function scanSessionsWithTag(name: string): Promise<TaggedSession[]> {
  const hits: TaggedSession[] = []
  for (const { src, dir, encodedDir } of await allSessionDirs()) {
    let files: string[]
    try {
      files = (await fs.promises.readdir(dir)).filter((f) => f.endsWith('.jsonl'))
    } catch {
      continue
    }
    for (const f of files) {
      const file = path.join(dir, f)
      let tags: string[]
      try {
        tags = await readEffectiveTags(file)
      } catch {
        // One unreadable transcript must not abort the sweep. It is counted as a
        // failure by the caller instead, which is what stops a partial sweep from
        // completing a destructive operation.
        continue
      }
      if (tags.includes(name)) {
        hits.push({ file, sourceId: src.id, encodedDir, sessionId: f.replace(/\.jsonl$/, ''), tags })
      }
    }
  }
  return [...hits, ...codexSessionsWithTag(name)]
}

/** How many sessions carry `name`, read fresh. Guards the destructive verbs. */
export async function countSessionsWithTag(name: string): Promise<number> {
  return (await scanSessionsWithTag(name)).length
}

// The label manager asks for the count of every label at once. One sweep answers all
// of them, a request made while it runs joins it, and a transcript whose mtime and size
// have not moved is not read again on the next one. Same reader and the same "the set
// carries it" rule as scanSessionsWithTag, so the count shown before a destructive verb
// is the one that verb then finds.
const tagSetCache = new StatCache<string[]>(5000)
const countSweep = new InFlight<Map<string, number>>()

/** Exported for the tests. */
export function clearTagCounts(): void {
  tagSetCache.clear()
  countSweep.invalidate()
}

async function cachedEffectiveTags(file: string): Promise<string[]> {
  // Stat first: a write landing mid-read leaves an older stamp, so the next sweep reads again.
  const st = await fs.promises.stat(file)
  const hit = tagSetCache.get(file, st.mtimeMs, st.size)
  if (hit) return hit
  const tags = await readEffectiveTags(file)
  tagSetCache.set(file, st.mtimeMs, st.size, tags)
  return tags
}

async function sweepTagCounts(): Promise<Map<string, number>> {
  const sets: string[][] = []
  for (const { dir } of await allSessionDirs()) {
    let files: string[]
    try {
      files = (await fs.promises.readdir(dir)).filter((f) => f.endsWith('.jsonl'))
    } catch {
      continue
    }
    for (const f of files) {
      try {
        sets.push(await cachedEffectiveTags(path.join(dir, f)))
      } catch {
        // Unreadable now: it counts for nothing, as in scanSessionsWithTag.
      }
    }
  }
  sets.push(...Object.values(getCodexSessionTags()))
  return countTags(sets)
}

/** How many sessions carry each tag, from one sweep shared by concurrent callers. */
export function sessionTagCounts(): Promise<Map<string, number>> {
  return countSweep.run(sweepTagCounts)
}

/** After any tag write: a count read before it must not be handed to anyone new. */
function tagsWritten(): void {
  countSweep.invalidate()
}

/**
 * Apply `change` to the tag set of every session carrying `name`.
 *
 * Returns how many were rewritten and how many failed. The caller decides what a
 * partial result means — for the vocabulary verbs it means the registry is left
 * alone, so a tag that is still applied somewhere never loses its entry.
 */
export async function rewriteTagAcrossSessions(
  name: string,
  change: (tags: string[]) => string[]
): Promise<{ changed: number; failed: number }> {
  let changed = 0
  let failed = 0
  for (const hit of await scanSessionsWithTag(name)) {
    try {
      if (hit.file) await writeSessionTags(hit.file, hit.sessionId, change(hit.tags))
      else setCodexSessionTags(hit.sourceId, hit.sessionId, normalizeTags(change(hit.tags)))
      changed++
    } catch {
      failed++
    } finally {
      tagsWritten()
    }
  }
  return { changed, failed }
}

/**
 * Write the tags of one session, wherever that session keeps them.
 *
 * The single write path the IPC handler uses, so a Codex conversation and a Claude
 * Code one are tagged by the same call. Returns the normalised set, or null when the
 * ids address no session at all. Invalid input throws, exactly as `writeSessionTags`
 * does — the handler already turns that into its own answer.
 */
export async function writeTagsForSession(
  sourceId: string,
  encodedDir: string,
  sessionId: string,
  tags: unknown
): Promise<string[] | null> {
  try {
    if (await resolveCodexFor(sourceId)) {
      const clean = normalizeTags(tags)
      setCodexSessionTags(sourceId, sessionId, clean)
      return clean
    }
    const file = await safeSessionPath(sourceId, encodedDir, sessionId)
    if (!file) return null
    return await writeSessionTags(file, sessionId, tags)
  } finally {
    tagsWritten()
  }
}

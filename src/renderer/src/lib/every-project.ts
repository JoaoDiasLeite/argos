import { CCProject, CCSessionMeta } from '../types'
import { fold } from './project-artifacts'

/**
 * The Sessions and Artifacts entries above the project list: every listed project read
 * as one. Pure, so the reading order and the matching can be tested without a view.
 */

/** Stands where a project's key would. No folder normalises to it. */
export const EVERY_PROJECT = '*'

/** How a session or a listed folder names the place it is filed in. */
export function addressOf(x: Pick<CCProject, 'sourceId' | 'encodedDir'>): string {
  return `${x.sourceId}:${x.encodedDir}`
}

/** A forked or copied transcript can keep its id in another folder, so the id alone is
 *  not enough to tell two rows apart across projects. */
export function sameSession(a: CCSessionMeta, b: CCSessionMeta | null): boolean {
  return !!b && a.sessionId === b.sessionId && addressOf(a) === addressOf(b)
}

/** Folders read at once. Each read walks a folder's transcripts. */
const READS_AT_ONCE = 4

/**
 * Read every folder, a few at a time, handing over all that is known after each one, so
 * the list can fill in while the large ones are still being read. A folder that cannot be
 * read is left out. Stops asking once `wanted` says no.
 */
export async function readFolders(
  folders: CCProject[],
  read: (folder: CCProject) => Promise<CCSessionMeta[]>,
  onProgress: (sessions: CCSessionMeta[]) => void,
  wanted: () => boolean
): Promise<CCSessionMeta[]> {
  const found: CCSessionMeta[] = []
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < folders.length && wanted()) {
      const folder = folders[next++]
      const sessions = await read(folder).catch(() => [])
      if (!sessions.length || !wanted()) continue
      found.push(...sessions)
      onProgress(newestFirst(found))
    }
  }
  await Promise.all(Array.from({ length: READS_AT_ONCE }, worker))
  return newestFirst(found)
}

function newestFirst(sessions: CCSessionMeta[]): CCSessionMeta[] {
  return [...sessions].sort((a, b) => b.updatedAt - a.updatedAt)
}

/** Case- and accent-insensitive match on the title or the project's name. */
export function filterSessions(
  sessions: CCSessionMeta[],
  query: string,
  projectOf: (s: CCSessionMeta) => string
): CCSessionMeta[] {
  const q = fold(query.trim())
  if (!q) return sessions
  return sessions.filter((s) => fold(s.title).includes(q) || fold(projectOf(s)).includes(q))
}

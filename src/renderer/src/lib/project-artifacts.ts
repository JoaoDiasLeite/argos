import { CCSessionMeta, SessionArtifact } from '../types'

/**
 * The artifacts of a project, gathered from its sessions. Pure, so the merge rules can
 * be tested without a view.
 */

export interface ProjectArtifact extends SessionArtifact {
  /** The session the entry is shown under, and the one a click reads. */
  session: CCSessionMeta
}

/** One entry per artifact across sessions, newest first. */
export function projectArtifacts(sessions: CCSessionMeta[]): ProjectArtifact[] {
  // In order of precedence, so the first entry seen for an artifact is the one kept. On
  // a tie (a forked transcript repeats its history) that is the first in list order.
  const all = sessions
    .flatMap((session) => session.artifacts.map((a) => ({ ...a, session })))
    .sort((a, b) => b.updatedAt - a.updatedAt)

  // Each row remembers every id and url it has gone by.
  let rows: { entry: ProjectArtifact; ids: Set<string>; urls: Set<string> }[] = []
  for (const a of all) {
    const [kept, ...others] = rows.filter((r) => r.ids.has(a.id) || r.urls.has(a.url))
    if (!kept) {
      rows.push({ entry: a, ids: new Set([a.id]), urls: new Set([a.url]) })
      continue
    }
    // One entry can show that rows taken for different artifacts are the same one.
    for (const other of others) {
      other.ids.forEach((id) => kept.ids.add(id))
      other.urls.forEach((url) => kept.urls.add(url))
      kept.entry.title ||= other.entry.title
    }
    kept.ids.add(a.id)
    kept.urls.add(a.url)
    kept.entry.title ||= a.title
    if (others.length) rows = rows.filter((r) => !others.includes(r))
  }
  return rows.map((r) => r.entry)
}

/** For matching: without accents or case. */
export function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()
}

/** Case- and accent-insensitive match on the artifact's title or its session's title, and
 *  on the project's name where the list spans several. */
export function filterArtifacts(
  list: ProjectArtifact[],
  query: string,
  projectOf: (s: CCSessionMeta) => string = () => ''
): ProjectArtifact[] {
  const q = fold(query.trim())
  if (!q) return list
  return list.filter((a) => [a.title, a.session.title, projectOf(a.session)].some((text) => fold(text).includes(q)))
}

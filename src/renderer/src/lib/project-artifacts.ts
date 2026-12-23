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
  // In order of precedence, so the first entry seen for an artifact is the one kept. A
  // tie is a forked transcript repeating its history: the original session owns it.
  const all = sessions
    .flatMap((session) => session.artifacts.map((a) => ({ ...a, session })))
    .sort((a, b) => b.updatedAt - a.updatedAt || a.session.createdAt - b.session.createdAt)

  const out: ProjectArtifact[] = []
  const byId = new Map<string, ProjectArtifact>()
  const byUrl = new Map<string, ProjectArtifact>()
  for (const a of all) {
    const kept = byId.get(a.id) ?? byUrl.get(a.url)
    if (!kept) out.push(a)
    else if (!kept.title) kept.title = a.title
    byId.set(a.id, kept ?? a)
    byUrl.set(a.url, kept ?? a)
  }
  return out
}

function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()
}

/** Case- and accent-insensitive match on the artifact's title or its session's title. */
export function filterArtifacts(list: ProjectArtifact[], query: string): ProjectArtifact[] {
  const q = fold(query.trim())
  if (!q) return list
  return list.filter((a) => fold(a.title).includes(q) || fold(a.session.title).includes(q))
}

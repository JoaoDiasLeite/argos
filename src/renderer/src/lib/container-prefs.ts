/**
 * What the containers list remembers between visits, per place it lists (this computer, or
 * one server): which compose projects are open, and whether only running containers show.
 * A project is closed unless it was opened, so a long list starts as its project names and a
 * project that appears later starts closed too.
 */

export const CONTAINER_PREFS_KEY = 'argos.containers.prefs.v1'

export interface ContainerPrefs {
  /** The compose projects left open. */
  open: string[]
  runningOnly: boolean
}

export type ContainerPrefsBySource = Record<string, ContainerPrefs>

/** Bounds on what is kept: a removed server or project should not stay in storage for ever. */
const MAX_SOURCES = 100
const MAX_OPEN = 200

export const NO_CONTAINER_PREFS: ContainerPrefs = { open: [], runningOnly: false }

function onePrefs(v: unknown): ContainerPrefs | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  const open = Array.isArray(o.open) ? o.open.filter((x): x is string => typeof x === 'string').slice(0, MAX_OPEN) : []
  return { open, runningOnly: o.runningOnly === true }
}

/** Anything that is not what `serializeContainerPrefs` wrote reads as nothing remembered. */
export function parseContainerPrefs(raw: string | null): ContainerPrefsBySource {
  if (!raw) return {}
  try {
    const v: unknown = JSON.parse(raw)
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
    const out: ContainerPrefsBySource = {}
    for (const [key, value] of Object.entries(v as Record<string, unknown>).slice(0, MAX_SOURCES)) {
      const p = onePrefs(value)
      if (p) out[key] = p
    }
    return out
  } catch {
    return {}
  }
}

export function containerPrefsFor(all: ContainerPrefsBySource, sourceKey: string): ContainerPrefs {
  return all[sourceKey] ?? NO_CONTAINER_PREFS
}

/**
 * `all` with one source's preferences replaced. A source back at the defaults is dropped,
 * and the source just written is the last to go when there are too many.
 */
export function withContainerPrefs(all: ContainerPrefsBySource, sourceKey: string, prefs: ContainerPrefs): ContainerPrefsBySource {
  const rest = Object.entries(all).filter(([key]) => key !== sourceKey)
  const open = [...new Set(prefs.open)].sort().slice(0, MAX_OPEN)
  if (open.length === 0 && !prefs.runningOnly) return Object.fromEntries(rest)
  return Object.fromEntries([...rest.slice(-(MAX_SOURCES - 1)), [sourceKey, { open, runningOnly: prefs.runningOnly }]])
}

export function serializeContainerPrefs(all: ContainerPrefsBySource): string {
  return JSON.stringify(all)
}

/** A project's open state flipped. */
export function toggleOpenProject(open: string[], project: string): string[] {
  return open.includes(project) ? open.filter((p) => p !== project) : [...open, project]
}

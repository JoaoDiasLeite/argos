import { isPlainObject, type JsonLoad } from './json-load-pure'

/** A saved sprint is an object with an id; anything else in the folder is not a sprint. */
export const isSavedSprint = (v: unknown): v is { id: string } =>
  isPlainObject(v) && typeof v.id === 'string' && v.id.length > 0

export interface SprintFileLoad<S> {
  sprints: S[]
  /** File names that exist but could not be used (damaged or locked), left on disk. */
  unreadable: string[]
}

/**
 * Read every sprint file on its own, so one bad file costs that sprint and not the whole
 * board. The bad ones are named so the board can say it is showing fewer than are saved.
 */
export function loadSprintFiles<S>(
  files: string[],
  read: (file: string) => JsonLoad<S>
): SprintFileLoad<S> {
  const sprints: S[] = []
  const unreadable: string[] = []
  for (const file of files) {
    const r = read(file)
    if (r.kind === 'ok') sprints.push(r.value)
    else if (r.kind !== 'missing') unreadable.push(file)
  }
  return { sprints, unreadable }
}

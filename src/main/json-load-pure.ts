import type { MessageKey, MessageParams, TFunction } from '../shared/i18n'

/**
 * How to react to the outcome of reading a JSON state file. Pure (no fs, no electron) so
 * the decision is testable on its own; json-file.ts feeds it the real reader.
 *
 * - `missing`: the file does not exist (fresh install) — start on defaults, as always.
 * - `ok`: parsed and accepted.
 * - `corrupt`: the content was read but is not valid JSON, or not the expected shape —
 *   keep a copy before anything overwrites it, then start on defaults.
 * - `unreadable`: the content could not be read at all (EBUSY/EPERM from an antivirus
 *   or sync lock). The file is probably fine, so it must not be quarantined, and nothing
 *   may overwrite it with defaults this session.
 */
export type JsonLoad<T> =
  | { kind: 'missing' }
  | { kind: 'ok'; value: T }
  | { kind: 'corrupt' }
  | { kind: 'unreadable'; error: unknown }

/** `read` is expected to throw like readJsonFile: fs errors carry a `code`, bad JSON is a SyntaxError. */
export function classifyJsonRead<T>(read: () => unknown, accept: (v: unknown) => v is T): JsonLoad<T> {
  let raw: unknown
  try {
    raw = read()
  } catch (e) {
    if (e instanceof SyntaxError) return { kind: 'corrupt' }
    const code = (e as NodeJS.ErrnoException | null)?.code
    if (code === 'ENOENT' || code === 'ENOTDIR') return { kind: 'missing' }
    return { kind: 'unreadable', error: e }
  }
  return accept(raw) ? { kind: 'ok', value: raw } : { kind: 'corrupt' }
}

/** A plain JSON object — not null, not an array. */
export const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** Names of `<base>.corrupt-<ts>` copies to delete so at most `keep` remain (oldest first). */
export function staleCorruptCopies(names: string[], base: string, keep: number): string[] {
  const prefix = `${base}.corrupt-`
  const copies = names
    .filter((n) => n.startsWith(prefix) && /^\d+$/.test(n.slice(prefix.length)))
    .sort((a, b) => Number(a.slice(prefix.length)) - Number(b.slice(prefix.length)))
  return copies.slice(0, Math.max(0, copies.length - keep))
}

/** Why a state file that is there could not be used. */
export type StateLoadFailure = { kind: 'corrupt' } | { kind: 'unreadable'; code?: string }

/**
 * Thrown by resolveStateLoad. The message is English, for logs and for a model that reads
 * the store; the IPC handler that serves the file to a window words it again in the
 * operator's language from `failure` (see stateLoadText).
 */
export class StateLoadError extends Error {
  constructor(message: string, readonly failure: StateLoadFailure) {
    super(message)
    this.name = 'StateLoadError'
  }
}

/**
 * Turn a load into a value, or throw when the file is there but could not be used.
 * For a store whose callers cannot tell "nothing saved yet" from "could not read what
 * was saved": a damaged or locked file must not come back as the empty default, or the
 * next save writes the default over it. `what` names the file in the message.
 */
export function resolveStateLoad<T, V>(
  load: JsonLoad<V>,
  whenMissing: () => T,
  fromValue: (v: V) => T,
  what: string
): T {
  switch (load.kind) {
    case 'missing':
      return whenMissing()
    case 'ok':
      return fromValue(load.value)
    case 'corrupt':
      throw new StateLoadError(`${what} is damaged and could not be read`, { kind: 'corrupt' })
    case 'unreadable': {
      const code = (load.error as NodeJS.ErrnoException | null)?.code
      throw new StateLoadError(`${what} could not be read${code ? ` (${code})` : ''}`, { kind: 'unreadable', code })
    }
  }
}

/**
 * The words for a StateLoadError a window shows: `damaged` or `unreadable` filled with
 * `params`, then the system's error code when there is one. Anything else comes back as
 * null, to be passed on as it was.
 */
export function stateLoadText(
  e: unknown,
  t: TFunction,
  keys: { damaged: MessageKey; unreadable: MessageKey },
  params: MessageParams = {}
): string | null {
  if (!(e instanceof StateLoadError)) return null
  if (e.failure.kind === 'corrupt') return t(keys.damaged, params)
  const text = t(keys.unreadable, params)
  return e.failure.code ? `${text} (${e.failure.code})` : text
}

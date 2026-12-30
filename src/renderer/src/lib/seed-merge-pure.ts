import { mergeById } from './merge-by-id'

/**
 * Merging a seed read from main into state that a push channel is already feeding.
 *
 * The order is subscribe first, then seed, and the latest word wins: a seed is a snapshot
 * taken at some moment, and by the time its reply lands the channel may already have said
 * something newer about the same thing. The seed may only fill in what no event has
 * spoken for since the subscription.
 */

/**
 * A set of ids (busy or waiting terminals) after its seed arrives. `touched` holds every id
 * an event named since the subscription; for those the current membership stands, for all
 * others the seed's does. Returns `current` itself when nothing changes, so a state setter
 * can bail out.
 */
export function seedIdSet(current: ReadonlySet<string>, seed: readonly string[], touched: ReadonlySet<string>): Set<string> {
  const next = new Set<string>()
  for (const id of seed) if (!touched.has(id)) next.add(id)
  for (const id of current) if (touched.has(id)) next.add(id)
  if (next.size === current.size && [...next].every((id) => current.has(id))) return current as Set<string>
  return next
}

/** The same for a map (what each waiting terminal waits for): `touched` ids keep what they have. */
export function seedMap<V>(current: ReadonlyMap<string, V>, seed: ReadonlyMap<string, V>, touched: ReadonlySet<string>): Map<string, V> {
  const next = new Map<string, V>()
  for (const [id, v] of seed) if (!touched.has(id)) next.set(id, v)
  for (const [id, v] of current) if (touched.has(id)) next.set(id, v)
  if (next.size === current.size && [...next].every(([id, v]) => current.get(id) === v)) return current as Map<string, V>
  return next
}

/**
 * A queue of requests after its seed arrives. A request the operator (or main) resolved
 * since the subscription must not come back from a snapshot taken before it was resolved;
 * `resolved` says which those are. What is already queued is kept as it is.
 */
export function seedQueue<T>(
  current: T[],
  seed: readonly T[],
  key: (item: T) => string,
  resolved: (item: T) => boolean
): T[] {
  return mergeById(current, seed.filter((item) => !resolved(item)), key)
}

/** A single value (a usage report) after its seed arrives: a pushed value is newer, keep it. */
export function seedValue<T>(current: T, seed: T, pushed: boolean): T {
  return pushed ? current : seed
}

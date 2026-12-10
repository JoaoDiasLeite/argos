/**
 * A list with one item patched, and the patched item, or the list itself and undefined
 * when no item has that id.
 *
 * For an edit that has to save (or announce) the patched item at once. Building that item
 * inside a state updater and reading it on the next line assumes React ran the updater
 * synchronously, which it does not promise; this builds it from the latest list the caller
 * holds instead, and the caller applies the same patch in its updater.
 */
export function patchById<T extends { id: string }>(
  list: readonly T[],
  id: string,
  patch: (item: T) => T
): { list: T[]; patched: T | undefined } {
  const i = list.findIndex((s) => s.id === id)
  if (i === -1) return { list: list as T[], patched: undefined }
  const patched = patch(list[i])
  const next = list.slice()
  next[i] = patched
  return { list: next, patched }
}

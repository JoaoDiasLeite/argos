/**
 * A small LRU keyed by file path and validated by mtime + size, so a transcript that has
 * not changed is not parsed again. A changed or rewritten file simply misses (the stamp
 * differs) and is overwritten; a deleted one is never asked for and ages out of the bound.
 *
 * `onChange`, when given, is told after every write, removal or clear: it is how a cache
 * that is also kept on disk (transcript-index.ts) knows there is something to save.
 */
export class StatCache<V> {
  private readonly map = new Map<string, { mtimeMs: number; size: number; value: V }>()

  constructor(
    private readonly max: number,
    private readonly onChange?: () => void
  ) {}

  get(file: string, mtimeMs: number, size: number): V | undefined {
    const hit = this.map.get(file)
    if (!hit) return undefined
    if (hit.mtimeMs !== mtimeMs || hit.size !== size) {
      this.map.delete(file)
      this.onChange?.()
      return undefined
    }
    // Refresh recency: Map iterates in insertion order.
    this.map.delete(file)
    this.map.set(file, hit)
    return hit.value
  }

  set(file: string, mtimeMs: number, size: number, value: V): void {
    this.map.delete(file)
    this.map.set(file, { mtimeMs, size, value })
    this.trim()
    this.onChange?.()
  }

  delete(file: string): void {
    if (this.map.delete(file)) this.onChange?.()
  }

  clear(): void {
    const had = this.map.size > 0
    this.map.clear()
    if (had) this.onChange?.()
  }

  get size(): number {
    return this.map.size
  }

  /** Every entry, least recently used first (the order `hydrate` takes them back in). */
  entries(): [file: string, mtimeMs: number, size: number, value: V][] {
    return [...this.map].map(([file, e]) => [file, e.mtimeMs, e.size, e.value])
  }

  /**
   * Take in entries saved by an earlier run, least recently used first. They count as
   * older than anything already here, and a file already here keeps its own (newer)
   * entry. Not a change: what was loaded is already on disk.
   */
  hydrate(entries: ReadonlyArray<readonly [file: string, mtimeMs: number, size: number, value: V]>): void {
    const current = [...this.map]
    this.map.clear()
    for (const [file, mtimeMs, size, value] of entries) {
      this.map.delete(file)
      this.map.set(file, { mtimeMs, size, value })
    }
    for (const [file, e] of current) {
      this.map.delete(file)
      this.map.set(file, e)
    }
    this.trim()
  }

  /** Drop every entry whose file `gone` says no longer exists. */
  prune(gone: (file: string) => boolean): void {
    let dropped = false
    for (const file of [...this.map.keys()]) {
      if (gone(file)) {
        this.map.delete(file)
        dropped = true
      }
    }
    if (dropped) this.onChange?.()
  }

  private trim(): void {
    while (this.map.size > this.max) {
      const oldest = this.map.keys().next().value
      if (oldest === undefined) break
      this.map.delete(oldest)
    }
  }
}

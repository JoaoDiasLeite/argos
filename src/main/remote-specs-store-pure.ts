/**
 * The last reading of each server, with its time, and the reading under way. One reading per
 * server, replaced each time: no history is kept. Two callers asking for the same server at
 * once share one reading. A reading that lands after its server was forgotten (deleted, or
 * its address or route changed) is dropped: it may describe another machine. Free of electron
 * so it is tested.
 */
export class SpecsStore<V> {
  private readonly kept = new Map<string, { value: V; readAt: number }>()
  private readonly running = new Map<string, Promise<unknown>>()
  /** Bumped by each forget: a reading started before the last one is stale. */
  private readonly epochs = new Map<string, number>()

  /** Taken before a reading starts, and handed back to `keep` with its result. */
  epoch(hostId: string): number {
    return this.epochs.get(hostId) ?? 0
  }

  get(hostId: string): { value: V; readAt: number } | undefined {
    return this.kept.get(hostId)
  }

  /** Keeps the reading, unless the server was forgotten since `epoch` was taken: then null. */
  keep(hostId: string, value: V, readAt: number, epoch = this.epoch(hostId)): { value: V; readAt: number } | null {
    if (epoch !== this.epoch(hostId)) return null
    const entry = { value, readAt }
    this.kept.set(hostId, entry)
    return entry
  }

  /** Runs `job` for the server unless one is already running, whose answer is shared. */
  read<R>(hostId: string, job: () => Promise<R>): Promise<R> {
    const under = this.running.get(hostId) as Promise<R> | undefined
    if (under) return under
    const p = job().finally(() => {
      if (this.running.get(hostId) === p) this.running.delete(hostId)
    })
    this.running.set(hostId, p)
    return p
  }

  forget(hostId: string): void {
    this.epochs.set(hostId, this.epoch(hostId) + 1)
    // The next request reads again rather than joining a reading of the server as it was.
    this.running.delete(hostId)
    this.kept.delete(hostId)
  }
}

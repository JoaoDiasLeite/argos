/**
 * The last reading of each server, with its time, and the reading under way. One reading per
 * server, replaced each time: no history is kept. Two callers asking for the same server at
 * once share one reading. Free of electron so it is tested.
 */
export class SpecsStore<V> {
  private readonly kept = new Map<string, { value: V; readAt: number }>()
  private readonly running = new Map<string, Promise<unknown>>()

  get(hostId: string): { value: V; readAt: number } | undefined {
    return this.kept.get(hostId)
  }

  keep(hostId: string, value: V, readAt: number): { value: V; readAt: number } {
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
    this.kept.delete(hostId)
  }
}

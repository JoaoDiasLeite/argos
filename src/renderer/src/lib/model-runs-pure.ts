/**
 * The model runs a view started and the user may stop (the Planner's help, the standup
 * draft, the backfill). Main stops the run's process, but it can lose the race: an answer
 * already on its way still arrives. So the view, not main, decides that a run the user
 * stopped is over: whatever it answers afterwards is dropped, and nothing from it is
 * written. An answer that settled first stays the answer; a stop after it does nothing.
 */
export class ModelRuns {
  private readonly live = new Set<string>()

  constructor(private readonly newId: () => string = () => crypto.randomUUID()) {}

  /** A new run in flight, under the id to send with the request (and with a cancel). */
  begin(): string {
    const id = this.newId()
    this.live.add(id)
    return id
  }

  /** The user stopped the run. True when it was still in flight: the view goes back and
   *  tells main; false when it had already answered or been stopped (nothing to do). */
  cancel(id: string | null | undefined): boolean {
    if (!id || !this.live.has(id)) return false
    this.live.delete(id)
    return true
  }

  /** The run answered. True when its answer is to be used; false when the user stopped it. */
  settle(id: string): boolean {
    return this.live.delete(id)
  }

  /** The view that showed the runs went away: every run still in flight is stopped, as a
   *  cancel stops one, and their ids come back for main to be told. */
  cancelAll(): string[] {
    const ids = [...this.live]
    this.live.clear()
    return ids
  }
}

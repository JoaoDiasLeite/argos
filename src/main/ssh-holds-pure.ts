/**
 * Who is using a host's pooled SSH connection (sftp.ts), so one user letting go never ends
 * it under another (ARCH-17: closing the last Remote Session tab on a host used to end the
 * connection a running ops command was on).
 *
 * Every user takes a named hold: `remote-session` for the user's tabs on the host, `ops:<runId>`
 * for an ops run, `exec:<n>` for one command, and so on. The connection is ended only when
 * nothing holds it and no other pooled session rides it as its gateway. Pure: ending the
 * connection and counting riders are handed in, so the decisions are tested without ssh2.
 *
 * A hold is the owner's interest in the host, not tied to one connection: a connection that
 * drops leaves its holds in place, and the next call reconnects under them. Each owner lets
 * go on its own end (the tab's disconnect, the run's end, the command's finish), and an
 * entry with no holds left is removed, so nothing accumulates.
 */

/** The hold the user's Remote Session tabs on a host share: taken by every connect, let go
 *  when the renderer reports the last tab on the host closed. */
export const REMOTE_SESSION_HOLD = 'remote-session'

/** An ops run's hold on each host it may reach, from its start to its end. */
export const opsRunHold = (runId: string): string => `ops:${runId}`

export interface HoldHooks {
  /** Ends the host's pooled connection, live or still opening. A host with none is a no-op. */
  end(hostKey: string): void
  /** How many pooled sessions ride this host as their gateway (they die with it). */
  riders(hostKey: string): number
}

export class ConnectionHolds {
  private readonly held = new Map<string, Set<string>>()

  constructor(private readonly hooks: HoldHooks) {}

  /** Takes `owner`'s hold on the host. Taking it again is a no-op: a hold is not a count. */
  acquire(hostKey: string, owner: string): void {
    let set = this.held.get(hostKey)
    if (!set) {
      set = new Set()
      this.held.set(hostKey, set)
    }
    set.add(owner)
  }

  /**
   * Lets go of `owner`'s hold, and ends the connection if nothing else holds it now. False,
   * and nothing else happens, when `owner` held nothing there (a second release, or one after
   * `clear`): a stray release must not end a connection someone opened since.
   */
  release(hostKey: string, owner: string): boolean {
    const set = this.held.get(hostKey)
    if (!set?.delete(owner)) return false
    if (set.size === 0) this.held.delete(hostKey)
    this.endIfUnused(hostKey)
    return true
  }

  /**
   * The last Remote Session tab on the host closed: the tabs' hold goes, and the connection
   * ends unless another owner holds it or a server rides it, in which case the last of those
   * to let go ends it. True when it ended now.
   */
  closeTabs(hostKey: string): boolean {
    const set = this.held.get(hostKey)
    if (set?.delete(REMOTE_SESSION_HOLD) && set.size === 0) this.held.delete(hostKey)
    return this.endIfUnused(hostKey)
  }

  /** Lets go of `owner`'s holds on every host (an ops run's end). How many there were. */
  releaseOwner(owner: string): number {
    return this.releaseWhere((o) => o === owner)
  }

  /** Lets go of every hold whose owner starts with `prefix`, on every host. How many there were. */
  releaseByPrefix(prefix: string): number {
    return this.releaseWhere((o) => o.startsWith(prefix))
  }

  holders(hostKey: string): string[] {
    return [...(this.held.get(hostKey) ?? [])]
  }

  isHeld(hostKey: string): boolean {
    return this.held.has(hostKey)
  }

  /** Whether the host's connection may be ended now: nothing holds it and nothing rides it. */
  mayEnd(hostKey: string): boolean {
    return !this.isHeld(hostKey) && this.hooks.riders(hostKey) === 0
  }

  /** Ends the connection if `mayEnd`. True when it did. */
  endIfUnused(hostKey: string): boolean {
    if (!this.mayEnd(hostKey)) return false
    this.hooks.end(hostKey)
    return true
  }

  /**
   * Ends the connection whatever holds it: the host's address, login or gateway changed, or it
   * was deleted. The holds stay: their owners still want the host, the next call reconnects
   * with the new settings, and each owner's own release ends that connection as usual.
   */
  forceEnd(hostKey: string): void {
    this.hooks.end(hostKey)
  }

  /** Forgets every hold without ending anything: the caller is ending every connection (app quit). */
  clear(): void {
    this.held.clear()
  }

  private releaseWhere(match: (owner: string) => boolean): number {
    const touched: string[] = []
    let n = 0
    for (const [hostKey, set] of this.held) {
      for (const owner of [...set]) {
        if (!match(owner)) continue
        set.delete(owner)
        n++
        if (!touched.includes(hostKey)) touched.push(hostKey)
      }
      if (set.size === 0) this.held.delete(hostKey)
    }
    // Every hold is gone before any connection ends, so ending one cannot see a half-done release.
    for (const hostKey of touched) this.endIfUnused(hostKey)
    return n
  }
}

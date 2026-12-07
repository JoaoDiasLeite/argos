/**
 * Output coalescing for one pty, so a burst of tiny node-pty chunks reaches the renderer as
 * a few IPC messages rather than one each. Pure: the timer is injected, so tests drive it
 * with a fake clock.
 *
 * Order is the whole contract. Chunks are joined in arrival order and delivered through a
 * single sink, so the bytes the renderer sees are exactly the bytes node-pty produced. A
 * chunk is held for at most `delayMs`; it goes out sooner when the pending text reaches
 * `maxChars`, or when the owner flushes (the pty exited).
 *
 * Whatever must see every chunk the moment it arrives (the busy tracker, the OSC scanner)
 * runs before `push`, on the raw chunk. Only the delivery to the renderer is delayed.
 */

export interface CoalescerOptions {
  /** How long the first chunk of a batch may wait. */
  delayMs: number
  /** Pending characters at which the batch is sent at once. */
  maxChars: number
  setTimer: (fn: () => void, ms: number) => unknown
  clearTimer: (handle: unknown) => void
}

export const COALESCE_DELAY_MS = 12
export const COALESCE_MAX_CHARS = 64 * 1024

export class OutputCoalescer {
  private parts: string[] = []
  private size = 0
  private timer: unknown = null

  constructor(
    private readonly deliver: (data: string) => void,
    private readonly opts: CoalescerOptions
  ) {}

  push(data: string): void {
    if (!data) return
    this.parts.push(data)
    this.size += data.length
    if (this.size >= this.opts.maxChars) {
      this.flush()
      return
    }
    if (this.timer === null) this.timer = this.opts.setTimer(() => this.flush(), this.opts.delayMs)
  }

  /** Sends what is pending, now. A no-op when nothing is. */
  flush(): void {
    const data = this.take()
    if (data) this.deliver(data)
  }

  /** Drops what is pending without sending it (the caller already holds those bytes
   *  another way) and returns it. */
  discard(): string {
    return this.take()
  }

  private take(): string {
    if (this.timer !== null) {
      this.opts.clearTimer(this.timer)
      this.timer = null
    }
    const data = this.parts.length === 1 ? this.parts[0] : this.parts.join('')
    this.parts = []
    this.size = 0
    return data
  }
}

/**
 * SFTP requests with a deadline and a Stop (ARCH-11), and the remote write's `WriteFs` over
 * them (ARCH-10). For the ops agent's read, list and write (ops-exec.ts) and the Remote Session
 * editor's save (sftp.ts), each on a private SFTP channel of the host's pooled connection.
 *
 * SFTP cannot cancel one request, so a request that misses its deadline, or is running when
 * the signal aborts, ends its whole channel: the server closes every handle the channel had
 * open, and the request's late answer, if any, goes nowhere. Every later request on that
 * channel fails at once with the same reason. The pooled connection itself is left alone: a
 * Remote Session tab or another call may be using it, and its keepalive (15 s x 4) ends it if
 * the link itself is dead. Holds (ssh-holds-pure) are never touched here.
 */
import type { Client, SFTPWrapper, Stats } from 'ssh2'
import { raceDeadline } from './ops-exec-pure'
import {
  notOpenedError,
  recoverWrite,
  RENAME_UNSUPPORTED,
  SFTP_STEP_TIMEOUT_MS,
  sftpTransferTimeoutMs,
  type RemoteStat,
  type Stalled,
  type WriteFs,
  type WriteLeftover
} from './remote-write-pure'

/** Cleaning up after a stalled write. Short, and not cut short by Stop: it is what runs after one. */
export const SFTP_RECOVER_TIMEOUT_MS = 10_000

export class StalledError extends Error {
  constructor(
    readonly stalled: Stalled,
    readonly timeoutMs: number
  ) {
    super(stalled === 'aborted' ? 'stopped before the server answered' : `the server did not answer within ${Math.round(timeoutMs / 1000)}s`)
  }
}

export interface BoundedSftp {
  readonly sftp: SFTPWrapper
  /**
   * One request: `start` sends it and calls `done` with the server's answer. Rejects with a
   * StalledError when the deadline or the signal comes first, after ending the channel.
   */
  call<T>(timeoutMs: number, start: (done: (e: Error | null | undefined, v?: T) => void) => void): Promise<T>
  /** Why the channel was given up on, or null while it still works. */
  readonly lost: StalledError | null
  /** Ends the channel (idempotent). */
  end(): void
}

export function boundSftp(sftp: SFTPWrapper, signal?: AbortSignal): BoundedSftp {
  let lost: StalledError | null = null
  let ended = false
  const end = (): void => {
    if (ended) return
    ended = true
    try {
      sftp.end()
    } catch {
      // Channel already gone.
    }
  }
  return {
    sftp,
    get lost() {
      return lost
    },
    end,
    async call<T>(timeoutMs: number, start: (done: (e: Error | null | undefined, v?: T) => void) => void): Promise<T> {
      if (lost) throw lost
      if (signal?.aborted) {
        lost = new StalledError('aborted', timeoutMs)
        end()
        throw lost
      }
      const request = new Promise<T>((resolve, reject) => {
        try {
          start((e, v) => (e ? reject(e) : resolve(v as T)))
        } catch (e) {
          // ssh2 throws for a request it cannot send (an extension the server lacks).
          reject(e)
        }
      })
      const r = await raceDeadline(request, { timeoutMs, signal })
      if (r.ok) return r.value
      // A rejection that arrives after we stopped waiting is nobody's business.
      request.catch(() => undefined)
      lost = new StalledError(r.reason, timeoutMs)
      end()
      throw lost
    }
  }
}

function toRemoteStat(st: Stats): RemoteStat {
  const kind = st.isSymbolicLink() ? 'symlink' : st.isFile() ? 'file' : st.isDirectory() ? 'directory' : 'other'
  return { kind, mode: st.mode, uid: st.uid, gid: st.gid, size: st.size }
}

const STEP = SFTP_STEP_TIMEOUT_MS

/** The remote write's file operations over one bounded channel. */
export function writeFsOver(b: BoundedSftp): WriteFs {
  const s = b.sftp
  const plain = (start: (cb: (e: Error | null | undefined) => void) => void): Promise<void> =>
    b.call<void>(STEP, (done) => start((e) => done(e)))
  /** The open, with an error the server gave, or one for a request never sent, marked `notOpened`: nothing was touched. */
  const open = async (p: string, flags: 'wx' | 'w', attrs: { mode?: number }): Promise<Buffer> => {
    let sent = false
    try {
      return await b.call<Buffer>(STEP, (done) => {
        sent = true
        s.open(p, flags, attrs, done)
      })
    } catch (e) {
      // A stall after sending is not marked: the server may have opened (and truncated) it.
      throw sent && e instanceof StalledError ? e : notOpenedError(e)
    }
  }
  /** All of `data` through `handle`, flushed where the server offers fsync, then closed. */
  const fill = async (handle: Buffer, data: Buffer): Promise<void> => {
    try {
      if (data.length > 0) {
        await b.call<void>(sftpTransferTimeoutMs(data.length), (done) => s.write(handle, data, 0, data.length, 0, (e) => done(e)))
      }
      try {
        await b.call<void>(STEP, (done) => s.ext_openssh_fsync(handle, (e) => done(e)))
      } catch (e) {
        if (e instanceof StalledError) throw e
      }
    } catch (e) {
      if (!b.lost) await plain((cb) => s.close(handle, cb)).catch(() => undefined)
      throw e
    }
    await plain((cb) => s.close(handle, cb))
  }
  return {
    lstat: (p) => b.call<Stats>(STEP, (done) => s.lstat(p, done)).then(toRemoteStat),
    stat: (p) => b.call<Stats>(STEP, (done) => s.stat(p, done)).then(toRemoteStat),
    realpath: (p) => b.call<string>(STEP, (done) => s.realpath(p, done)),
    // 'wx': create, and fail if the name exists, so a planted file is never written through.
    createFile: async (p, data, mode) => fill(await open(p, 'wx', { mode }), data),
    // 'w' on a file that exists: the same file, truncated, its owner, group and mode kept.
    overwriteFile: async (p, data) => fill(await open(p, 'w', {}), data),
    async replace(from, to) {
      try {
        await plain((cb) => s.ext_openssh_rename(from, to, cb))
      } catch (e) {
        // ssh2 throws this, before sending anything, when the server lacks the extension.
        if (!(e instanceof StalledError) && /does not support this extended request/.test((e as Error).message)) {
          throw Object.assign(new Error('the server has no posix-rename'), { code: RENAME_UNSUPPORTED })
        }
        throw e
      }
    },
    rename: (from, to) => plain((cb) => s.rename(from, to, cb)),
    unlink: (p) => plain((cb) => s.unlink(p, cb))
  }
}

/** A fresh SFTP channel on `conn`, or why not; one that arrives after the deadline is closed. */
export async function openChannel(conn: Client, timeoutMs: number, signal?: AbortSignal): Promise<SFTPWrapper | StalledError | Error> {
  const open = new Promise<SFTPWrapper | Error>((resolve) => {
    try {
      conn.sftp((e, s) => resolve(e ?? s))
    } catch (e) {
      resolve(e instanceof Error ? e : new Error(String(e)))
    }
  })
  const r = await raceDeadline(open, {
    timeoutMs,
    signal,
    onLate: (s) => {
      if (!(s instanceof Error)) boundSftp(s).end()
    }
  })
  return r.ok ? r.value : new StalledError(r.reason, timeoutMs)
}

/**
 * After a new file's creation that left its temp file behind (its channel stalled or its link
 * dropped): remove it on a fresh channel (`open`; through a new connection if the old one
 * dropped). Bounded by SFTP_RECOVER_TIMEOUT_MS and not tied to any Stop. Returns what is
 * still there, or null.
 */
export async function recoverOnFreshChannel(open: () => Promise<SFTPWrapper | null>, leftover: WriteLeftover): Promise<WriteLeftover | null> {
  const deadline = Date.now() + SFTP_RECOVER_TIMEOUT_MS
  const o = await raceDeadline(open(), { timeoutMs: SFTP_RECOVER_TIMEOUT_MS, onLate: (s) => s && boundSftp(s).end() }).catch(() => null)
  if (!o?.ok || !o.value) return leftover
  const b = boundSftp(o.value)
  try {
    const r = await raceDeadline(recoverWrite(writeFsOver(b), leftover), { timeoutMs: deadline - Date.now() })
    return r.ok ? r.value : leftover
  } catch {
    return leftover
  } finally {
    b.end()
  }
}

/**
 * Writing a file on a server (ARCH-10), for the ops agent's `write` (ops-exec.ts) and the
 * Remote Session editor's save (sftp.ts). Pure: the SFTP calls are handed in as `WriteFs`, so
 * every failure point is tested with a fake. No ssh2, no electron.
 *
 * A file that exists is written in place: the file itself is opened for writing and its
 * content replaced, so it keeps its inode, owner, group, mode, SELinux label, ACLs and hard
 * links. Replacing it by a renamed copy would lose the label, the ACLs and the links, and could
 * lose the owner or group, which can stop the service that reads it. The cost: the open
 * truncates the file, so a link that drops or a disk that fills mid-write can leave it empty or
 * incomplete. That is why the ops write's backup is taken and checked first, and why such a
 * failure is reported as `partial`, never as "unchanged".
 *
 * A file that does not exist is created atomically: the content goes to
 * `.<name>.argos-<random>.tmp` in the same directory, created exclusively (an existing name
 * fails rather than being reused), and that is renamed into place with
 * posix-rename@openssh.com, or a plain rename on a server without it (enough, since nothing is
 * there to replace). Any failure before the rename removes the temp file, so the path is never
 * a half-written new file.
 *
 * The sequence, for `/etc/app/app.conf`:
 * 1. lstat the path. A symlink is resolved (realpath) and the file it points to is written,
 *    so the link stays a link. A dangling link, a directory or anything else is refused.
 * 2. `beforeReplace` (the ops write's backup), before anything is touched.
 * 3. Write in place (it exists) or through the temp file and the rename (it does not).
 */

/** SFTP status code for "no such file". */
export const SFTP_NO_SUCH_FILE = 2

/** The code a `WriteFs.replace` rejects with when the server has no posix-rename. */
export const RENAME_UNSUPPORTED = 'unsupported'

export interface RemoteStat {
  kind: 'file' | 'directory' | 'symlink' | 'other'
  mode: number
  uid: number
  gid: number
  size: number
}

/**
 * The SFTP calls the sequence needs. Each rejects with an Error carrying the SFTP status as
 * `code`; one that stalled or was stopped carries `stalled` instead, and the channel it was
 * on is gone, so nothing more is tried on it. `createFile` and `overwriteFile` reject with
 * `notOpened` set (see `notOpenedError`) when the open itself was refused or never sent: then
 * nothing was created or truncated.
 */
export interface WriteFs {
  lstat(p: string): Promise<RemoteStat>
  stat(p: string): Promise<RemoteStat>
  realpath(p: string): Promise<string>
  /** Creates `p` (failing if it exists) with `mode`, writes all of `data`, flushes it to disk
   *  when the server can, and closes it. */
  createFile(p: string, data: Buffer, mode: number): Promise<void>
  /** Opens the existing `p` for writing (truncating it), writes all of `data`, flushes it to
   *  disk when the server can, and closes it. Owner, group, mode and inode stay. */
  overwriteFile(p: string, data: Buffer): Promise<void>
  /** posix-rename@openssh.com: `to` is replaced in one step. Rejects with code
   *  RENAME_UNSUPPORTED when the server does not offer it. */
  replace(from: string, to: string): Promise<void>
  /** Plain SFTP rename. OpenSSH refuses it when `to` exists. */
  rename(from: string, to: string): Promise<void>
  unlink(p: string): Promise<void>
}

export type Stalled = 'timeout' | 'aborted'

const codeOf = (e: unknown): unknown => (e as { code?: unknown } | null)?.code
const stalledOf = (e: unknown): Stalled | undefined => (e as { stalled?: Stalled } | null)?.stalled
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))
const notOpenedOf = (e: unknown): boolean => (e as { notOpened?: unknown } | null)?.notOpened === true

export function isNoSuchFile(e: unknown): boolean {
  return codeOf(e) === SFTP_NO_SUCH_FILE
}

/**
 * `e`, from an open the server refused or that was never sent, as the error a `WriteFs` open
 * rejects with: same words, code and stall, plus `notOpened`. A new Error, since a stalled
 * channel rethrows one shared error to every later call.
 */
export function notOpenedError(e: unknown): Error {
  const stalled = stalledOf(e)
  return Object.assign(new Error(messageOf(e)), {
    ...(codeOf(e) !== undefined ? { code: codeOf(e) } : {}),
    ...(stalled ? { stalled } : {}),
    notOpened: true
  })
}

/** Whatever of ours may still be on the server after a failure, for `recoverWrite`. */
export interface WriteLeftover {
  /** The temp file of a new file's creation. */
  temp: string
}

/**
 * - `unchanged`: the file is as it was (a new one was not created).
 * - `old-or-new`: a new file's rename was sent and its answer never came: the path either does
 *   not exist yet or holds the new content, complete.
 * - `partial`: an existing file was being written in place: it may be empty or incomplete.
 */
export type TargetState = 'unchanged' | 'old-or-new' | 'partial'

export type WriteFailure = 'not-a-file' | 'dangling-link' | 'stat-failed' | 'prepare-failed' | 'write-failed' | 'rename-failed'

export type AtomicWriteOutcome =
  | {
      ok: true
      /** The file written: the path given, or the file its symlink points to. */
      target: string
      /** True when the file was new and created through the rename; false when an existing one was written in place. */
      created: boolean
    }
  | {
      ok: false
      reason: WriteFailure
      /** The server's own words, or ours, in English. */
      detail: string
      state: TargetState
      /** The file did not exist: the write was creating it. */
      creating: boolean
      /** Set when the call stalled or was stopped: the channel is gone, and `leftover` needs a fresh one. */
      stalled?: Stalled
      /** What could not be removed yet; null when nothing of ours is left. */
      leftover: WriteLeftover | null
    }

export interface ExistingFile {
  /** The file itself (a symlink resolved). */
  path: string
  stat: RemoteStat
}

export interface AtomicWriteOpts {
  /** Hex for the temp name; unpredictable, so another user cannot plant it. */
  random: () => string
  /**
   * Runs once the file is known and before anything is written: the ops write's backup.
   * Returns an error to refuse the write, which is then reported as `prepare-failed`.
   */
  beforeReplace?: (existing: ExistingFile | null) => Promise<string | null>
}

/** A new file: what writeFile asked for before, so the server's umask still decides. */
const NEW_FILE_MODE = 0o666

export function dirOf(p: string): string {
  const i = p.lastIndexOf('/')
  return i <= 0 ? '/' : p.slice(0, i)
}

export function baseOf(p: string): string {
  return p.slice(p.lastIndexOf('/') + 1)
}

/** `<dir>/.<name>.argos-<random>.tmp`: hidden, and ending in an extension no config loader includes. */
export function siblingName(target: string, random: string): string {
  const dir = dirOf(target)
  return `${dir === '/' ? '' : dir}/.${baseOf(target)}.argos-${random}.tmp`
}

/**
 * Write `data` to `path`: in place when it exists, created atomically when it does not (see the
 * top of the file). On a failure that did not stall, a temp file it created is removed on the
 * same channel before returning; whatever is still in `leftover` then (after a stall, or a link
 * that dropped) is the caller's to retry with `recoverWrite` on a fresh channel.
 */
export async function atomicWrite(fs: WriteFs, path: string, data: Buffer, opts: AtomicWriteOpts): Promise<AtomicWriteOutcome> {
  let creating = false
  const fail = (reason: WriteFailure, e: unknown, state: TargetState = 'unchanged'): AtomicWriteOutcome => ({
    ok: false,
    reason,
    detail: messageOf(e),
    state,
    creating,
    ...(stalledOf(e) ? { stalled: stalledOf(e) } : {}),
    leftover: null
  })

  // 1. What is there, through a symlink.
  let target = path
  let existing: RemoteStat | null = null
  try {
    const l = await fs.lstat(path)
    if (l.kind === 'symlink') {
      try {
        target = await fs.realpath(path)
        existing = await fs.stat(target)
      } catch (e) {
        if (stalledOf(e)) return fail('stat-failed', e)
        return fail('dangling-link', new Error(`${path} is a symlink to a file that does not exist`))
      }
    } else {
      existing = l
    }
  } catch (e) {
    if (!isNoSuchFile(e)) return fail('stat-failed', e)
    creating = true
  }
  if (existing && existing.kind !== 'file') return fail('not-a-file', new Error(`${target} is not a regular file`))

  // 2. The backup, before anything changes.
  if (opts.beforeReplace) {
    let refused: string | null
    try {
      refused = await opts.beforeReplace(existing ? { path: target, stat: existing } : null)
    } catch (e) {
      return fail('prepare-failed', e)
    }
    if (refused !== null) return fail('prepare-failed', new Error(refused))
  }

  // 3a. An existing file, in place. Once the open is sent the file may be truncated.
  if (existing) {
    try {
      await fs.overwriteFile(target, data)
      return { ok: true, target, created: false }
    } catch (e) {
      return fail('write-failed', e, notOpenedOf(e) ? 'unchanged' : 'partial')
    }
  }

  // 3b. A new file, through a temp file. From its creation, whatever fails leaves it to remove.
  const temp = siblingName(target, opts.random())
  const failLeaving = async (reason: WriteFailure, e: unknown, state: TargetState = 'unchanged'): Promise<AtomicWriteOutcome> => {
    const out = fail(reason, e, state)
    if (out.ok) return out
    const leftover: WriteLeftover = { temp }
    // A stalled channel is gone: the caller recovers on a fresh one.
    if (out.stalled) return { ...out, leftover }
    return { ...out, leftover: await recoverWrite(fs, leftover) }
  }

  try {
    await fs.createFile(temp, data, NEW_FILE_MODE)
  } catch (e) {
    // Refused at the open (a folder the login cannot create files in): nothing to remove.
    return notOpenedOf(e) ? fail('write-failed', e) : failLeaving('write-failed', e)
  }

  try {
    await fs.replace(temp, target)
    return { ok: true, target, created: true }
  } catch (e) {
    if (codeOf(e) !== RENAME_UNSUPPORTED) {
      // An answer that never came: the server may have renamed it.
      return failLeaving('rename-failed', e, stalledOf(e) ? 'old-or-new' : 'unchanged')
    }
  }
  // No posix-rename: a plain rename is enough, since nothing is at the path to replace.
  try {
    await fs.rename(temp, target)
    return { ok: true, target, created: true }
  } catch (e) {
    return failLeaving('rename-failed', e, stalledOf(e) ? 'old-or-new' : 'unchanged')
  }
}

/** Remove the temp file a failed creation left. Best effort, and safe to repeat on a fresh channel. */
export async function recoverWrite(fs: WriteFs, leftover: WriteLeftover): Promise<WriteLeftover | null> {
  try {
    await fs.unlink(leftover.temp)
    return null
  } catch (e) {
    return isNoSuchFile(e) ? null : leftover
  }
}

/**
 * A failed write for the model and the ledger (English): what went wrong, then what state the
 * file is in, where its backup is, and what of ours is left on the server, so nobody has to
 * guess.
 */
export function describeWriteFailure(
  path: string,
  f: { detail: string; state: TargetState; creating: boolean; left: WriteLeftover | null; backup?: string }
): string {
  const parts = [`${f.detail}.`]
  if (f.state === 'unchanged') parts.push(f.creating ? `${path} was not created.` : `${path} was not changed.`)
  else if (f.state === 'old-or-new') {
    parts.push(`The rename into place was sent but never confirmed: ${path} either does not exist or holds the new content, complete. Read it to see which.`)
  } else if (f.backup) {
    parts.push(`${path} was being written in place and may now be empty or incomplete. Restore it from the backup at ${f.backup} before anything else.`)
  } else {
    parts.push(`${path} was being written in place and may now be empty or incomplete, and no backup was taken. Write it again before anything else.`)
  }
  if (f.left?.temp) parts.push(`A temporary file may remain at ${f.left.temp}.`)
  if (f.backup && f.state !== 'partial') parts.push(`The backup of the previous file is at ${f.backup}.`)
  return parts.join(' ')
}

// ─── Deadlines ────────────────────────────────────────────────────────────────────

/**
 * One SFTP request that moves no bulk data (stat, readdir, open, rename, chmod...). The same
 * 30 s as a script upload: a healthy server answers in milliseconds, so this only ever fires
 * on a link or a filesystem that has stopped answering (a hung NFS mount).
 */
export const SFTP_STEP_TIMEOUT_MS = 30_000
/**
 * The slowest link a transfer is allowed to be on before it counts as stalled: 64 KiB/s
 * (about 0.5 Mbit/s, a poor VPN). The largest ops read (2 MiB) then gets about a minute on
 * top of the step time.
 */
export const SFTP_MIN_BYTES_PER_SEC = 64 * 1024
/** No transfer waits longer than the longest command may run (OPS_MAX_TIMEOUT_MS): a 64 MiB backup gets 10 minutes, not 17. */
export const SFTP_MAX_TRANSFER_TIMEOUT_MS = 10 * 60 * 1000

/** The deadline for one request that moves `bytes`: the step time plus the bytes at the slowest rate allowed, capped. */
export function sftpTransferTimeoutMs(bytes: number): number {
  const ms = SFTP_STEP_TIMEOUT_MS + Math.ceil((Math.max(0, bytes) / SFTP_MIN_BYTES_PER_SEC) * 1000)
  return Math.min(ms, SFTP_MAX_TRANSFER_TIMEOUT_MS)
}

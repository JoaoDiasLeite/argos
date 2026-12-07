/**
 * Replacing a file on a server without ever leaving it empty or half-written (ARCH-10): the
 * new content goes to a temp file next to it, which is renamed over the file only once it is
 * complete. Used by the ops agent's `write` (ops-exec.ts) and the Remote Session editor's save
 * (sftp.ts). Pure: the SFTP calls are handed in as `WriteFs`, so every failure point is tested
 * with a fake. No ssh2, no electron.
 *
 * The sequence, for `/etc/app/app.conf`:
 * 1. lstat the path. A symlink is resolved (realpath) and the file it points to is written,
 *    so the link stays a link. A dangling link, a directory or anything else is refused.
 * 2. stat the file: its mode, owner and group (a new file has none to keep).
 * 3. `beforeReplace` (the ops write's backup), still before anything else is touched.
 * 4. Create `.app.conf.argos-<random>.tmp` in the same directory, exclusively (an existing
 *    name fails rather than being reused), mode 0600 while it fills, write it all, flush it
 *    to disk when the server offers fsync, close it.
 * 5. Give it the file's owner and group (only when they differ: chown is for root, but a
 *    user may still set a group they belong to), then the file's mode. An owner or group that
 *    cannot be kept refuses the write: a config file that changes group can stop the service
 *    that reads it.
 * 6. Rename it over the file with posix-rename@openssh.com, which replaces it in one step.
 *    A server without that extension gets the fallback below.
 * Any failure before the rename removes the temp file and leaves the file as it was.
 *
 * The fallback (no posix-rename): plain SFTP rename, which OpenSSH refuses when the target
 * exists. For a new file that is enough. For an existing one: rename the file aside to
 * `.app.conf.argos-<random>.old`, rename the temp into place, remove the aside copy. Between
 * the two renames (one round trip) the path does not exist, though both versions are complete
 * on disk; a failure of the second rename moves the original back.
 *
 * A directory the user cannot create files in, though the file itself is writable, cannot be
 * written atomically. That is refused (nothing changed) rather than written in place: on a
 * client server a refused write is recoverable, a truncated config is an outage.
 */

/** SFTP status codes the sequence tells apart. */
export const SFTP_NO_SUCH_FILE = 2
export const SFTP_PERMISSION_DENIED = 3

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
 * on is gone, so nothing more is tried on it.
 */
export interface WriteFs {
  lstat(p: string): Promise<RemoteStat>
  stat(p: string): Promise<RemoteStat>
  realpath(p: string): Promise<string>
  /** Creates `p` (failing if it exists) with `mode`, writes all of `data`, flushes it to disk
   *  when the server can, and closes it. */
  createFile(p: string, data: Buffer, mode: number): Promise<void>
  chown(p: string, uid: number, gid: number): Promise<void>
  chmod(p: string, mode: number): Promise<void>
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

export function isNoSuchFile(e: unknown): boolean {
  return codeOf(e) === SFTP_NO_SUCH_FILE
}

/** Whatever of ours may still be on the server after a failure, for `recoverWrite`. */
export interface WriteLeftover {
  /** The file the write was for (the link's target when the path was a symlink). */
  target: string
  temp?: string
  /** The original, renamed aside by the fallback and not yet moved back. */
  aside?: string
}

/**
 * - `unchanged`: the file is as it was.
 * - `old-or-new`: the rename was sent and its answer never came: the file holds either its
 *   old or its new content, complete either way.
 * - `aside`: the fallback moved the original aside and could not put it back: the path is
 *   missing and the original is at `leftover.aside`.
 */
export type TargetState = 'unchanged' | 'old-or-new' | 'aside'

export type WriteFailure =
  | 'not-a-file'
  | 'dangling-link'
  | 'stat-failed'
  | 'prepare-failed'
  | 'dir-not-writable'
  | 'ownership'
  | 'write-failed'
  | 'rename-failed'

export type AtomicWriteOutcome =
  | {
      ok: true
      /** The file written: the path given, or the file its symlink points to. */
      target: string
      created: boolean
      /** The fallback left the original's copy here (it could not be removed). */
      asideLeft?: string
    }
  | {
      ok: false
      reason: WriteFailure
      /** The server's own words, or ours, in English. */
      detail: string
      state: TargetState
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
  /** Hex for the temp and aside names; unpredictable, so another user cannot plant them. */
  random: () => string
  /**
   * Runs once the file is known and before anything is created: the ops write's backup.
   * Returns an error to refuse the write, which is then reported as `prepare-failed`.
   */
  beforeReplace?: (existing: ExistingFile | null) => Promise<string | null>
}

/** What the new file must look like before it goes into place. */
const KEEP_MODE_BITS = 0o7777
/** A new file: what writeFile asked for before, so the server's umask still decides. */
const NEW_FILE_MODE = 0o666
/** The temp file while it fills, so the content is never readable by more than the final file. */
const TEMP_MODE = 0o600

export function dirOf(p: string): string {
  const i = p.lastIndexOf('/')
  return i <= 0 ? '/' : p.slice(0, i)
}

export function baseOf(p: string): string {
  return p.slice(p.lastIndexOf('/') + 1)
}

/** `<dir>/.<name>.argos-<random>.<ext>`: hidden, and ending in an extension no config loader includes. */
export function siblingName(target: string, random: string, ext: 'tmp' | 'old'): string {
  const dir = dirOf(target)
  return `${dir === '/' ? '' : dir}/.${baseOf(target)}.argos-${random}.${ext}`
}

/**
 * Replace `path` with `data`, never leaving it partly written (see the top of the file). On a
 * failure that did not stall, what it created is removed on the same channel before returning;
 * whatever is still in `leftover` then (after a stall, or a link that dropped) is the caller's
 * to retry with `recoverWrite` on a fresh channel.
 */
export async function atomicWrite(fs: WriteFs, path: string, data: Buffer, opts: AtomicWriteOpts): Promise<AtomicWriteOutcome> {
  const fail = (reason: WriteFailure, e: unknown, state: TargetState = 'unchanged'): AtomicWriteOutcome => ({
    ok: false,
    reason,
    detail: messageOf(e),
    state,
    ...(stalledOf(e) ? { stalled: stalledOf(e) } : {}),
    leftover: null
  })

  // 1-2. What is there, through a symlink.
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
  }
  if (existing && existing.kind !== 'file') return fail('not-a-file', new Error(`${target} is not a regular file`))

  // 3. The backup, before anything changes.
  if (opts.beforeReplace) {
    let refused: string | null
    try {
      refused = await opts.beforeReplace(existing ? { path: target, stat: existing } : null)
    } catch (e) {
      return fail('prepare-failed', e)
    }
    if (refused !== null) return fail('prepare-failed', new Error(refused))
  }

  // 4. The temp file. From here, whatever fails leaves it to remove.
  const temp = siblingName(target, opts.random(), 'tmp')
  const failLeaving = async (
    reason: WriteFailure,
    e: unknown,
    state: TargetState = 'unchanged',
    aside?: string
  ): Promise<AtomicWriteOutcome> => {
    const out = fail(reason, e, state)
    if (out.ok) return out
    const leftover: WriteLeftover = { target, temp, ...(aside ? { aside } : {}) }
    // A stalled channel is gone: the caller recovers on a fresh one.
    if (out.stalled) return { ...out, leftover }
    const r = await recoverWrite(fs, leftover, state)
    return { ...out, state: r.state, leftover: r.left }
  }

  try {
    await fs.createFile(temp, data, existing ? TEMP_MODE : NEW_FILE_MODE)
  } catch (e) {
    if (codeOf(e) === SFTP_PERMISSION_DENIED && !stalledOf(e)) {
      // Nothing was created, so there is nothing to remove.
      return fail(
        'dir-not-writable',
        new Error(`cannot create a temporary file in ${dirOf(target)} (${messageOf(e)}), so ${target} cannot be replaced safely`)
      )
    }
    return failLeaving('write-failed', e)
  }

  // 5. Owner, group, mode.
  if (existing) {
    try {
      const mine = await fs.lstat(temp)
      if (mine.uid !== existing.uid || mine.gid !== existing.gid) {
        try {
          // Root may set any owner; anyone else only a group they belong to, on a file of theirs.
          await fs.chown(temp, existing.uid, existing.gid)
        } catch (e) {
          if (stalledOf(e)) throw e
          throw new Error(
            mine.uid !== existing.uid
              ? `${target} belongs to uid ${existing.uid}, and this login cannot give the new file that owner (${messageOf(e)})`
              : `${target} has group gid ${existing.gid}, and this login cannot give the new file that group (${messageOf(e)})`
          )
        }
      }
    } catch (e) {
      return failLeaving(stalledOf(e) ? 'write-failed' : 'ownership', e)
    }
    try {
      await fs.chmod(temp, existing.mode & KEEP_MODE_BITS)
    } catch (e) {
      return failLeaving('write-failed', e)
    }
  }

  // 6. Into place.
  try {
    await fs.replace(temp, target)
    return { ok: true, target, created: !existing }
  } catch (e) {
    if (codeOf(e) !== RENAME_UNSUPPORTED) {
      // An answer that never came: the server may have renamed it.
      return failLeaving('rename-failed', e, stalledOf(e) ? 'old-or-new' : 'unchanged')
    }
  }
  return fallbackRename(fs, temp, target, !existing, opts, failLeaving)
}

/** Step 6 on a server without posix-rename (see the top of the file). */
async function fallbackRename(
  fs: WriteFs,
  temp: string,
  target: string,
  created: boolean,
  opts: AtomicWriteOpts,
  failLeaving: (reason: WriteFailure, e: unknown, state?: TargetState, aside?: string) => Promise<AtomicWriteOutcome>
): Promise<AtomicWriteOutcome> {
  if (created) {
    try {
      await fs.rename(temp, target)
      return { ok: true, target, created }
    } catch (e) {
      return failLeaving('rename-failed', e, stalledOf(e) ? 'old-or-new' : 'unchanged')
    }
  }
  const aside = siblingName(target, opts.random(), 'old')
  try {
    await fs.rename(target, aside)
  } catch (e) {
    // Stalled: the original may or may not have moved; recovery looks before it acts.
    return stalledOf(e) ? failLeaving('rename-failed', e, 'aside', aside) : failLeaving('rename-failed', e)
  }
  try {
    await fs.rename(temp, target)
  } catch (e) {
    return failLeaving('rename-failed', e, 'aside', aside)
  }
  try {
    await fs.unlink(aside)
    return { ok: true, target, created }
  } catch {
    // The new file is in place; the old copy is only clutter, and the caller names it.
    return { ok: true, target, created, asideLeft: aside }
  }
}

/**
 * Undo what a failed write left: put an original moved aside back where nothing has taken its
 * place, and remove the temp file. Best effort, and safe to repeat on a fresh channel. The
 * state is `unchanged` once an aside copy is back; an aside copy is never removed here, since
 * after a stall it may be the only complete version.
 */
export async function recoverWrite(
  fs: WriteFs,
  leftover: WriteLeftover,
  state: TargetState
): Promise<{ left: WriteLeftover | null; state: TargetState }> {
  let aside = leftover.aside
  let temp = leftover.temp
  if (aside) {
    try {
      await fs.lstat(aside)
      try {
        await fs.lstat(leftover.target)
        // Something is at the path again (our rename did land): keep the aside copy, and say so.
        if (state === 'aside') state = 'old-or-new'
      } catch (e) {
        if (!isNoSuchFile(e)) throw e
        await fs.rename(aside, leftover.target)
        aside = undefined
        if (state === 'aside') state = 'unchanged'
      }
    } catch (e) {
      // Never moved aside (the first rename did not land): nothing to put back.
      if (isNoSuchFile(e)) {
        aside = undefined
        if (state === 'aside') state = 'unchanged'
      }
    }
  }
  if (temp) {
    try {
      await fs.unlink(temp)
      temp = undefined
    } catch (e) {
      if (isNoSuchFile(e)) temp = undefined
    }
  }
  return { left: aside || temp ? { target: leftover.target, ...(temp ? { temp } : {}), ...(aside ? { aside } : {}) } : null, state }
}

/**
 * A failed write for the model and the ledger (English): what went wrong, then what state the
 * file is in and what of ours is left on the server, so nobody has to guess.
 */
export function describeWriteFailure(path: string, f: { detail: string; state: TargetState; left: WriteLeftover | null }): string {
  const parts = [`${f.detail}.`]
  if (f.state === 'unchanged') parts.push(`${path} was not changed.`)
  else if (f.state === 'old-or-new') {
    parts.push(`The rename into place was sent but never confirmed: ${path} holds either its previous or its new content, complete either way. Read it to see which.`)
  } else {
    parts.push(`${path} may be missing: its previous version was moved to ${f.left?.aside ?? 'a temporary name'} and could not be moved back. Move it back before anything else.`)
  }
  if (f.left?.temp) parts.push(`A temporary file may remain at ${f.left.temp}.`)
  if (f.left?.aside && f.state !== 'aside') parts.push(`The previous version is also at ${f.left.aside}.`)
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

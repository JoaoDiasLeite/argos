/**
 * The ops executor's ssh2 backend (docs/OPS_AGENT_PLAN.md §4). It rides the one `Client`
 * per host that sftp.ts keeps, so an ops run and a Connect tab share host-key trust and
 * auth. Everything here returns a result shape; nothing throws across IPC.
 *
 * Argv arrives already gated. This module only quotes it (`shellJoin`) and runs it: it
 * never decides what may run, and it never sees the raw string the model sent.
 *
 * The decisions that can be tested without a server (output cap, backup name, the
 * per-host queue, abort fan-out) live in ops-exec-pure.ts and are re-exported here.
 */
import { randomBytes } from 'crypto'
import * as path from 'path'
import type { ClientChannel, FileEntryWithStats, SFTPWrapper, Stats } from 'ssh2'
import { getRemoteClient, holdConnection, releaseConnectionOwner } from './sftp'
import {
  boundSftp,
  recoverOnFreshChannel,
  SFTP_RECOVER_TIMEOUT_MS,
  StalledError,
  writeFsOver,
  type BoundedSftp
} from './sftp-bounded'
import {
  atomicWrite,
  describeWriteFailure,
  SFTP_STEP_TIMEOUT_MS,
  sftpTransferTimeoutMs
} from './remote-write-pure'
import { explainSftpOpenForAgent, isSafeRemotePath } from './sftp-pure'
import { testConnection } from './ssh'
import { shellJoin } from './ops-gate-pure'
import { sha256Hex } from './ops-audit-pure'
import { t } from './i18n'
import {
  backupPathFor,
  failedExec,
  makeCapture,
  makeUploadLeftovers,
  newRevealToken,
  raceDeadline,
  removeUpload,
  scriptExecArgv,
  sweepUploads,
  type ExecOpts,
  type ExecResult,
  type OpsBackend,
  type OpsListResult,
  type OpsReadResult,
  type OpsWriteResult,
  type Raced,
  type ScriptHooks,
  type UploadRemover,
  type UploadSite
} from './ops-exec-pure'

export {
  createExecutor,
  type ExecOpts,
  type ExecResult,
  type OpsBackend,
  type OpsExecutor,
  type OpsListEntry,
  type OpsListResult,
  type OpsReadResult,
  type OpsWriteResult
} from './ops-exec-pure'

/** After SIGTERM, how long a command gets before we close its channel. */
const TERM_GRACE_MS = 5000
/** After close(), how long we wait for the channel to say so before giving up on it. */
const CLOSE_GRACE_MS = 2000
/** A file bigger than this is not copied for a backup; the write is refused instead. */
const MAX_BACKUP_BYTES = 64 * 1024 * 1024
/** SFTP status code for "no such file". */
const SFTP_NO_SUCH_FILE = 2

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e))

// ─── exec ─────────────────────────────────────────────────────────────────────────

async function exec(hostId: string, argv: string[], opts: ExecOpts): Promise<ExecResult> {
  const startedAt = Date.now()
  const elapsed = (): number => Date.now() - startedAt
  if (opts.signal.aborted) return failedExec('aborted before start')
  if (argv.length === 0) return failedExec('empty argv')
  const client = await getRemoteClient(hostId)
  if (!client.ok) return failedExec(client.error, elapsed())
  if (opts.signal.aborted) return failedExec('aborted before start', elapsed())
  const conn = client.conn

  return new Promise<ExecResult>((resolve) => {
    const out = makeCapture(opts.maxOutputBytes)
    const err = makeCapture(opts.maxOutputBytes)
    let stream: ClientChannel | null = null
    let exitCode: number | null = null
    let exitSignal: string | undefined
    let timedOut = false
    let aborted = false
    let failure: string | undefined
    let settled = false
    const timers: ReturnType<typeof setTimeout>[] = []

    const finish = (error?: string): void => {
      if (settled) return
      settled = true
      for (const t of timers) clearTimeout(t)
      opts.signal.removeEventListener('abort', onAbort)
      conn.removeListener('close', onConnClose)
      const why = error ?? failure ?? (aborted ? 'aborted' : undefined)
      resolve({
        ok: why === undefined,
        exitCode,
        ...(exitSignal ? { signal: exitSignal } : {}),
        timedOut,
        durationMs: elapsed(),
        stdout: out.text(),
        stderr: err.text(),
        stdoutBytes: out.bytes,
        stderrBytes: err.bytes,
        truncated: out.truncated || err.truncated,
        ...(why !== undefined ? { error: why } : {})
      })
    }

    // TERM first so the command can clean up; many sshd builds ignore channel signals,
    // so the close after the grace period is what actually ends it. No KILL (plan §4).
    let stopping = false
    const stop = (): void => {
      if (stopping) return
      stopping = true
      if (!stream) return finish()
      try {
        stream.signal('TERM')
      } catch {
        // The server may refuse signals; the close below still ends the channel.
      }
      timers.push(
        setTimeout(() => {
          try {
            stream?.close()
          } catch {
            // Already closing.
          }
          timers.push(setTimeout(() => finish(), CLOSE_GRACE_MS))
        }, TERM_GRACE_MS)
      )
    }
    function onAbort(): void {
      aborted = true
      stop()
    }
    function onConnClose(): void {
      finish(failure ?? 'connection closed before the command finished')
    }

    opts.signal.addEventListener('abort', onAbort, { once: true })
    conn.on('close', onConnClose)
    timers.push(
      setTimeout(() => {
        timedOut = true
        stop()
      }, Math.max(1, opts.timeoutMs))
    )

    try {
      conn.exec(shellJoin(argv), { pty: false }, (e, ch) => {
        if (e) return finish(e.message)
        stream = ch
        if (settled) {
          // Aborted or dropped while the channel was opening; do not leave it running.
          try {
            ch.close()
          } catch {
            // ignore
          }
          return
        }
        ch.on('data', (d: Buffer) => out.push(d))
        ch.stderr.on('data', (d: Buffer) => err.push(d))
        ch.on('exit', (code: number | null, sig?: string) => {
          if (typeof code === 'number') exitCode = code
          else if (sig) exitSignal = sig
        })
        ch.on('error', (ce: Error) => {
          failure = ce.message
        })
        ch.on('close', () => finish())
        try {
          if (opts.stdin !== undefined) ch.end(opts.stdin)
          else ch.end()
        } catch (we) {
          failure = message(we)
        }
      })
    } catch (e) {
      finish(message(e))
    }
  })
}

// ─── SFTP helpers ─────────────────────────────────────────────────────────────────

type Fail = { ok: false; error: string }

const p = {
  stat: (s: SFTPWrapper, f: string) =>
    new Promise<{ st: Stats } | { code: number | string | undefined; error: string }>((resolve) =>
      s.stat(f, (e, st) =>
        resolve(e ? { code: (e as Error & { code?: number | string }).code, error: e.message } : { st })
      )
    ),
  writeFile: (s: SFTPWrapper, f: string, data: Buffer, mode?: number) =>
    new Promise<void>((resolve, reject) =>
      s.writeFile(f, data, mode === undefined ? {} : { mode }, (e) => (e ? reject(e) : resolve()))
    ),
  chmod: (s: SFTPWrapper, f: string, mode: number) =>
    new Promise<void>((resolve, reject) => s.chmod(f, mode, (e) => (e ? reject(e) : resolve()))),
  mkdir: (s: SFTPWrapper, d: string, mode: number) =>
    new Promise<Error | null>((resolve) => s.mkdir(d, { mode }, (e) => resolve(e ?? null))),
  realpath: (s: SFTPWrapper, f: string) =>
    new Promise<string>((resolve, reject) => s.realpath(f, (e, r) => (e ? reject(e) : resolve(r))))
}

/**
 * `fn` on a private SFTP channel of the shared connection, every request bounded and ended by
 * `signal` (sftp-bounded.ts), the channel ended after. Private rather than sftp.ts's session
 * channel because a stalled request ends its channel, and ending the session's would take the
 * user's Remote Session tab with it.
 */
async function onPrivateChannel<T>(hostId: string, signal: AbortSignal | undefined, fn: (b: BoundedSftp) => Promise<T>): Promise<T | Fail> {
  const opened = await openSftpBounded(hostId, SFTP_STEP_TIMEOUT_MS, signal)
  if (!opened.ok) return { ok: false, error: new StalledError(opened.reason, SFTP_STEP_TIMEOUT_MS).message }
  if ('ok' in opened.value) return opened.value
  const b = boundSftp(opened.value, signal)
  try {
    return await fn(b)
  } catch (e) {
    return { ok: false, error: message(e) }
  } finally {
    b.end()
  }
}

// ─── read / list / write ──────────────────────────────────────────────────────────

async function read(hostId: string, filePath: string, maxBytes: number, signal?: AbortSignal): Promise<OpsReadResult> {
  if (!isSafeRemotePath(filePath)) return { ok: false, error: 'Invalid remote path' }
  return onPrivateChannel<OpsReadResult>(hostId, signal, async (b) => {
    let size: number
    try {
      size = (await b.call<Stats>(SFTP_STEP_TIMEOUT_MS, (done) => b.sftp.stat(filePath, done))).size
    } catch (e) {
      if (e instanceof StalledError) throw e
      return { ok: false, error: 'Could not stat file' }
    }
    if (size > maxBytes) return { ok: true, tooLarge: true }
    // Sized to the file, so a big read on a slow link is not cut short.
    const buf = await b.call<Buffer>(sftpTransferTimeoutMs(size), (done) => b.sftp.readFile(filePath, done))
    if (buf.includes(0)) return { ok: true, binary: true }
    return { ok: true, content: buf.toString('utf-8') }
  })
}

async function list(hostId: string, dir: string, signal?: AbortSignal): Promise<OpsListResult> {
  if (!isSafeRemotePath(dir)) return { ok: false, error: 'Invalid remote path' }
  return onPrivateChannel<OpsListResult>(hostId, signal, async (b) => {
    const items = await b.call<FileEntryWithStats[]>(SFTP_STEP_TIMEOUT_MS, (done) => b.sftp.readdir(dir, done))
    const entries = items.map((e) => ({ name: e.filename, type: entryType(e.attrs), size: e.attrs.size, mtime: e.attrs.mtime * 1000 }))
    // Folders first, then by name, as the Remote Session browser lists them.
    entries.sort((x, y) => {
      if (x.type === 'directory' && y.type !== 'directory') return -1
      if (x.type !== 'directory' && y.type === 'directory') return 1
      return x.name.localeCompare(y.name)
    })
    return { ok: true, entries }
  })
}

function entryType(st: Stats): string {
  if (st.isDirectory()) return 'directory'
  if (st.isSymbolicLink()) return 'symlink'
  if (st.isFile()) return 'file'
  return 'other'
}

/**
 * Backup, then write (remote-write-pure.ts): an existing file in place, keeping its owner,
 * group, mode, label and ACLs; a new one created atomically. A write in place that fails
 * midway can leave the file empty or incomplete, so the backup comes first: it keeps the
 * original's permission bits, since it may be a file only root should read, and is checked for
 * size before the write goes on, and a failure names it. No backup is made for a file that does
 * not exist yet; any other stat failure refuses the write, because "could not back up" must not
 * quietly become "wrote without a backup".
 */
async function write(hostId: string, filePath: string, content: string, backup: boolean, signal?: AbortSignal): Promise<OpsWriteResult> {
  if (!isSafeRemotePath(filePath)) return { ok: false, error: 'Invalid remote path' }
  const bytes = Buffer.from(content, 'utf-8')
  let backupPath: string | undefined
  let beforeSha256: string | undefined
  const done = await onPrivateChannel(hostId, signal, async (b) => {
    const fs = writeFsOver(b)
    return atomicWrite(fs, filePath, bytes, {
      random: () => randomBytes(8).toString('hex'),
      beforeReplace: backup
        ? async (existing) => {
            if (!existing) return null
            if (existing.stat.size > MAX_BACKUP_BYTES) return `${filePath} is ${existing.stat.size} bytes, too large to back up`
            const before = await b.call<Buffer>(sftpTransferTimeoutMs(existing.stat.size), (cb) => b.sftp.readFile(existing.path, cb))
            const bp = backupPathFor(filePath, new Date())
            try {
              await fs.createFile(bp, before, existing.stat.mode & 0o777)
              const st = await fs.stat(bp)
              if (st.size !== before.length) return `the backup ${bp} has ${st.size} bytes instead of ${before.length}`
            } catch (e) {
              throw new Error(`could not back up ${filePath} to ${bp} (${message(e)}); an incomplete backup may remain there`)
            }
            backupPath = bp
            beforeSha256 = sha256Hex(before)
            return null
          }
        : undefined
    })
  })
  if ('reason' in done) {
    // What the write's own channel could not remove (it stalled, or the link dropped) is
    // tried once more on a fresh one.
    const left = done.leftover ? await recoverOnFreshChannel(async () => freshChannel(hostId), done.leftover) : null
    // A backup taken before the failure is on the server: say where (and, for a file left
    // partly written, to restore it), since the ledger only records write.backup for a write
    // that worked.
    return { ok: false, error: describeWriteFailure(filePath, { ...done, left, ...(backupPath ? { backup: backupPath } : {}) }) }
  }
  if (!done.ok) return done
  return {
    ok: true,
    ...(done.created ? { created: true as const } : {}),
    ...(backupPath ? { backupPath } : {}),
    ...(beforeSha256 ? { beforeSha256 } : {}),
    afterSha256: sha256Hex(bytes)
  }
}

async function freshChannel(hostId: string): Promise<SFTPWrapper | null> {
  const o = await openSftpBounded(hostId, SFTP_RECOVER_TIMEOUT_MS)
  return o.ok && !('ok' in o.value) ? o.value : null
}

// ─── runScript ────────────────────────────────────────────────────────────────────

const SCRIPT_NAME = /^[A-Za-z0-9._-]+$/

/** Opening the SFTP channel and putting the script there. A script is small (ops-runbook-pure caps it). */
const UPLOAD_TIMEOUT_MS = 30_000
/** Removing an upload, at the end of a call or of the run. Not cut short by Stop. */
const CLEANUP_TIMEOUT_MS = 10_000

/** Uploads not yet confirmed removed; removeUploads retries them at the end of the run. */
const leftovers = makeUploadLeftovers()

/** A fresh SFTP channel, closed again if it only arrives after we stopped waiting. */
function openSftpBounded(hostId: string, timeoutMs: number, signal?: AbortSignal): Promise<Raced<SFTPWrapper | Fail>> {
  const open = (async (): Promise<SFTPWrapper | Fail> => {
    const client = await getRemoteClient(hostId)
    if (!client.ok) return { ok: false, error: client.error }
    return new Promise<SFTPWrapper | Fail>((resolve) => {
      try {
        client.conn.sftp((e, s) => resolve(e ? { ok: false, error: explainSftpOpenForAgent(e.message) } : s))
      } catch (e) {
        resolve({ ok: false, error: message(e) })
      }
    })
  })()
  return raceDeadline(open, { timeoutMs, signal, onLate: (s) => endSftp(s) })
}

function endSftp(s: SFTPWrapper | Fail | null): void {
  if (!s || 'ok' in s) return
  try {
    s.end()
  } catch {
    // Channel already gone.
  }
}

const isNoSuchFile = (e: Error | null | undefined): boolean => (e as (Error & { code?: unknown }) | null)?.code === SFTP_NO_SUCH_FILE

function remover(sftp: SFTPWrapper): UploadRemover {
  return {
    unlink: (f) => new Promise((resolve) => sftp.unlink(f, (e) => resolve(!e || isNoSuchFile(e) ? 'gone' : 'failed'))),
    rmdir: (d) => new Promise((resolve) => sftp.rmdir(d, (e) => resolve(!e || isNoSuchFile(e) ? 'gone' : 'failed')))
  }
}

/**
 * Remove one call's upload, on its own channel when it has one that still works, else on
 * a fresh one; bounded, and not tied to the run's abort. True once it is gone; otherwise
 * it stays in `leftovers` for removeUploads.
 */
async function cleanUpload(hostId: string, site: UploadSite, sftp: SFTPWrapper | null): Promise<boolean> {
  const deadline = Date.now() + CLEANUP_TIMEOUT_MS
  let channel = sftp
  let opened: SFTPWrapper | null = null
  try {
    if (!channel) {
      const o = await openSftpBounded(hostId, CLEANUP_TIMEOUT_MS)
      if (!o.ok || 'ok' in o.value) return false
      channel = opened = o.value
    }
    const r = await raceDeadline(removeUpload(remover(channel), site), { timeoutMs: deadline - Date.now() })
    if (!r.ok) endSftp(channel)
    if (r.ok && r.value) leftovers.remove(hostId, site)
    return r.ok && r.value
  } catch {
    return false
  } finally {
    endSftp(opened)
  }
}

const stalled = (what: string, why: 'aborted' | 'timeout'): string =>
  why === 'aborted' ? `aborted while ${what}` : `timed out after ${UPLOAD_TIMEOUT_MS / 1000}s while ${what}`

/**
 * Upload to `~/.argos-ops/<random>/<name>` (0700 dir and file), exec it with the args as
 * separate quoted words, and remove both, and `~/.argos-ops` when empty, in `finally`.
 * Done over SFTP because `mkdir -p` as a shell wrapper is exactly the composition the gate
 * forbids. The upload is bounded by UPLOAD_TIMEOUT_MS and ends on the run's abort: SFTP
 * cannot cancel one request, so a stalled upload ends its channel and cleanup opens another.
 */
async function runScript(
  hostId: string,
  name: string,
  content: Buffer,
  args: string[],
  opts: ExecOpts,
  hooks: ScriptHooks = {}
): Promise<ExecResult> {
  if (!SCRIPT_NAME.test(name) || name === '.' || name === '..') return failedExec(`Invalid script name: ${name}`)
  if (opts.signal.aborted) return failedExec('aborted before start')
  const startedAt = Date.now()
  const elapsed = (): number => Date.now() - startedAt
  const bound = { signal: opts.signal, timeoutMs: UPLOAD_TIMEOUT_MS }

  const opened = await openSftpBounded(hostId, UPLOAD_TIMEOUT_MS, opts.signal)
  if (!opened.ok) return failedExec(stalled('opening SFTP', opened.reason), elapsed())
  if ('ok' in opened.value) return failedExec(opened.value.error, elapsed())
  const sftp = opened.value
  let usable = true
  let site: UploadSite | null = null
  let uploaded = false
  try {
    const up = await raceDeadline(
      (async (): Promise<string | null> => {
        const home = await p.realpath(sftp, '.')
        const base = path.posix.join(home, '.argos-ops')
        const dir = path.posix.join(base, randomBytes(8).toString('hex'))
        // Known before anything is created, so a stall at any later step is still cleaned up.
        site = { base, dir, file: path.posix.join(dir, name) }
        leftovers.add(hostId, site)
        await p.mkdir(sftp, base, 0o700) // fails harmlessly when it already exists
        const baseSt = await p.stat(sftp, base)
        if (!('st' in baseSt) || !baseSt.st.isDirectory()) return `Could not create ${base}`
        const mk = await p.mkdir(sftp, dir, 0o700)
        if (mk) return `Could not create ${dir}: ${mk.message}`
        await p.writeFile(sftp, site.file, content, 0o700)
        await p.chmod(sftp, site.file, 0o700) // the server's umask may have trimmed the mode
        return null
      })(),
      bound
    )
    if (!up.ok) {
      usable = false
      endSftp(sftp)
      return failedExec(stalled('uploading the script', up.reason), elapsed())
    }
    if (up.value !== null) return failedExec(up.value, elapsed())
    const remote = (site as UploadSite | null)?.file ?? ''
    uploaded = true
    await hooks.uploaded?.(remote)
    const r = await exec(hostId, scriptExecArgv(remote, args, opts.reveal === true ? newRevealToken() : null), opts)
    await hooks.finished?.(r)
    return r
  } catch (e) {
    return failedExec(message(e), elapsed())
  } finally {
    const s = site as UploadSite | null
    if (s) {
      const gone = await cleanUpload(hostId, s, usable ? sftp : null)
      if (uploaded && gone) await hooks.removed?.(s.file)
    }
    endSftp(sftp)
  }
}

/** The end of a run: one more bounded try at what a call could not remove. */
async function removeUploads(hostId: string): Promise<{ removed: string[]; left: string[] }> {
  const sites = leftovers.of(hostId)
  if (sites.length === 0) return { removed: [], left: [] }
  const files = (xs: UploadSite[]): string[] => xs.map((x) => x.file)
  const deadline = Date.now() + CLEANUP_TIMEOUT_MS
  const o = await openSftpBounded(hostId, CLEANUP_TIMEOUT_MS)
  if (!o.ok || 'ok' in o.value) return { removed: [], left: files(sites) }
  const sftp = o.value
  try {
    const r = await raceDeadline(sweepUploads(remover(sftp), sites), { timeoutMs: deadline - Date.now() })
    if (!r.ok) return { removed: [], left: files(sites) }
    for (const s of r.value.removed) leftovers.remove(hostId, s)
    return { removed: files(r.value.removed), left: files(r.value.left) }
  } catch {
    return { removed: [], left: files(sites) }
  } finally {
    endSftp(sftp)
  }
}

// ─── reachable ────────────────────────────────────────────────────────────────────

async function reachable(hostId: string, timeoutMs: number): Promise<{ ok: boolean; message: string }> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<{ ok: boolean; message: string }>((resolve) => {
    timer = setTimeout(
      // Only openOpsSession's refusal shows this, so it is in the operator's language.
      () => resolve({ ok: false, message: t('runbook.session.noAnswer', { seconds: Math.round(timeoutMs / 1000) }) }),
      timeoutMs
    )
  })
  try {
    return await Promise.race([
      testConnection(hostId).catch((e) => ({ ok: false, message: message(e) })),
      timeout
    ])
  } finally {
    clearTimeout(timer)
  }
}

export function createSshBackend(): OpsBackend {
  return { exec, read, list, write, runScript, reachable, removeUploads, hold: holdConnection, release: releaseConnectionOwner }
}

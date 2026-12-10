/**
 * The executor's contract and its pure parts (docs/OPS_AGENT_PLAN.md §4): the backend
 * interface, the output cap, the backup naming, the per-host FIFO queue and the executor
 * wrapper. No electron, no ssh2, no fs, so the fake backend and the tool tests can use the
 * real queue and abort fan-out instead of a lookalike. The ssh2 backend is `ops-exec.ts`.
 */
import { randomBytes } from 'crypto'

// ─── Contract ─────────────────────────────────────────────────────────────────────

export interface ExecOpts {
  timeoutMs: number
  /** Per stream. Bytes past it are counted, not kept. */
  maxOutputBytes: number
  /** Written to the command's stdin, which is then closed (sudo -S passwords). */
  stdin?: string
  signal: AbortSignal
  /** runScript only: run the script with a reveal token for this exec (scriptExecArgv), so
   *  it shows the client data it masks by default. Set by the tool handler from the gate's
   *  result, never from input. */
  reveal?: boolean
}

/**
 * How Argos asks a runbook script to stop masking client data, for one exec only. The
 * backend makes a fresh random token per call and hands it to the script twice: in the
 * environment (OPS_REVEAL_ENV=<token>, set by `env` on the exec itself) and as a reserved
 * first argument (OPS_REVEAL_ARG<token>). The script reveals only when both are there and
 * equal. The point is that the environment alone never suffices: a variable that is
 * already set for the SSH account (a forgotten export in a shell startup file, an
 * inherited one), whatever its value, comes with no reserved argument, and startup files
 * cannot add positional arguments to a command. The argument channel is closed to the
 * model: the gate refuses any script argument that starts with OPS_REVEAL_ARG_PREFIX, in
 * any position, and the model has no say over the environment (a script call carries
 * positional words only, and the gate refuses `env` and `VAR=…` words in a `run`).
 * The token is never recorded: the ledger and the host's syslog line keep the call's own
 * arguments and `reveal: true`, not this argv.
 */
export const OPS_REVEAL_ENV = 'ARGOS_REVEAL'
/** The reserved argument, followed by the token. Only Argos's own exec puts it there. */
export const OPS_REVEAL_ARG = '--argos-reveal='
/** What the gate refuses at the start of any script argument from a call. */
export const OPS_REVEAL_ARG_PREFIX = '--argos-reveal'
/** 128 random bits as 32 lowercase hex characters, the only shape the scripts accept. */
export const OPS_REVEAL_TOKEN_RE = /^[0-9a-f]{32}$/

/** A fresh reveal token for one script exec. */
export function newRevealToken(): string {
  return randomBytes(16).toString('hex')
}

/**
 * The argv that runs an uploaded script. With a reveal token: through `env` with
 * OPS_REVEAL_ENV set to it, and the reserved argument before the call's own arguments.
 */
export function scriptExecArgv(remotePath: string, args: string[], revealToken: string | null): string[] {
  if (revealToken === null) return [remotePath, ...args]
  if (!OPS_REVEAL_TOKEN_RE.test(revealToken)) throw new Error('reveal token must be 32 lowercase hex characters')
  return ['env', `${OPS_REVEAL_ENV}=${revealToken}`, remotePath, `${OPS_REVEAL_ARG}${revealToken}`, ...args]
}

/**
 * `ok` says the command was started and its channel closed on its own or by our timeout:
 * a non-zero exit is still `ok: true` with that `exitCode`, and a timeout is `ok: true`
 * with `timedOut`. `ok: false` means it never ran, the connection dropped, or the run was
 * aborted, and `error` says which. Output is whatever arrived before that point.
 */
export interface ExecResult {
  ok: boolean
  exitCode: number | null
  signal?: string
  timedOut: boolean
  durationMs: number
  stdout: string
  stderr: string
  stdoutBytes: number
  stderrBytes: number
  truncated: boolean
  error?: string
}

export type OpsReadResult =
  | { ok: true; content: string }
  | { ok: true; tooLarge: true }
  | { ok: true; binary: true }
  | { ok: false; error: string }

export interface OpsListEntry {
  name: string
  type: string
  size: number
  mtime: number
}

export type OpsListResult = { ok: true; entries: OpsListEntry[] } | { ok: false; error: string }

/** `created`: the file did not exist and was created; without it, an existing file was written in place. */
export type OpsWriteResult =
  | { ok: true; created?: true; backupPath?: string; beforeSha256?: string; afterSha256: string }
  | { ok: false; error: string }

/**
 * Points in a script run the caller hears about, to leave its own trace (the host's
 * syslog). Never throw from these: they run inside the upload's SFTP session.
 */
export interface ScriptHooks {
  /** The script is on the host at `remotePath` and about to run. */
  uploaded?(remotePath: string): Promise<void>
  /** The script ran; called before its file is removed. */
  finished?(result: ExecResult): Promise<void>
  /** The uploaded file and its folder were removed. */
  removed?(remotePath: string): Promise<void>
}

export interface OpsBackend {
  /** Run argv (already gated) on the host. The implementation quotes with shellJoin. stdin, if given, is written then closed (used for sudo -S passwords). */
  exec(hostId: string, argv: string[], opts: ExecOpts): Promise<ExecResult>
  /**
   * The file calls. Each SFTP request is bounded by a deadline sized to what it moves, and
   * `signal` (the run's Stop, the call's withdrawal) ends the call like it ends an exec.
   */
  read(hostId: string, path: string, maxBytes: number, signal?: AbortSignal): Promise<OpsReadResult>
  list(hostId: string, path: string, signal?: AbortSignal): Promise<OpsListResult>
  /** Replaces the file atomically: never left empty or half-written (remote-write-pure.ts). */
  write(hostId: string, path: string, content: string, backup: boolean, signal?: AbortSignal): Promise<OpsWriteResult>
  /** Upload a script to a private temp dir on the host, run it with args, delete it. */
  runScript(hostId: string, name: string, content: Buffer, args: string[], opts: ExecOpts, hooks?: ScriptHooks): Promise<ExecResult>
  reachable(hostId: string, timeoutMs: number): Promise<{ ok: boolean; message: string }>
  /**
   * Remove whatever runScript uploaded to this host and could not remove at the time (a
   * stalled or dropped connection), then its parent folder if that is now empty. Argos's
   * own housekeeping: it takes no paths, so nothing outside its own uploads can be named.
   */
  removeUploads(hostId: string): Promise<{ removed: string[]; left: string[] }>
  /**
   * Keep the host's connection open for `owner` (an ops run) until `release`, so a Remote
   * Session tab closing on the same host does not end it under the run (ARCH-17). Optional:
   * a backend with no shared connection has nothing to hold.
   */
  hold?(hostId: string, owner: string): void
  /** Let go of every hold `owner` took; a connection nothing else uses then ends. Idempotent. */
  release?(owner: string): void
}

/** An ExecResult for a command that never produced anything. */
export function failedExec(error: string, durationMs = 0): ExecResult {
  return {
    ok: false,
    exitCode: null,
    timedOut: false,
    durationMs,
    stdout: '',
    stderr: '',
    stdoutBytes: 0,
    stderrBytes: 0,
    truncated: false,
    error
  }
}

// ─── Output cap ───────────────────────────────────────────────────────────────────

export interface Capture {
  push(chunk: Buffer | string): void
  /** Kept bytes as UTF-8, with a `[truncated N bytes]` marker when bytes were dropped. */
  text(): string
  /** Every byte seen, kept or not: the ledger records the real size. */
  readonly bytes: number
  readonly truncated: boolean
}

/**
 * Keep the first `maxBytes` of a stream and count the rest. Counting continues past the
 * cap because "the command printed 40 MB" is itself a finding the ledger should hold.
 */
export function makeCapture(maxBytes: number): Capture {
  const cap = Math.max(0, Math.floor(maxBytes))
  const chunks: Buffer[] = []
  let kept = 0
  let seen = 0
  return {
    push(chunk) {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf-8') : chunk
      seen += buf.length
      if (kept >= cap) return
      const part = buf.length <= cap - kept ? buf : buf.subarray(0, cap - kept)
      chunks.push(part)
      kept += part.length
    },
    text() {
      const s = Buffer.concat(chunks).toString('utf-8')
      return seen > kept ? `${s}\n[truncated ${seen - kept} bytes]` : s
    },
    get bytes() {
      return seen
    },
    get truncated() {
      return seen > kept
    }
  }
}

// ─── Backup naming ────────────────────────────────────────────────────────────────

/**
 * `<path>.argos-<ISO time>.bak`, colons replaced so the name is also valid when the file
 * is later copied to a Windows machine. Milliseconds keep two writes in one second apart.
 */
export function backupPathFor(path: string, at: Date): string {
  return `${path}.argos-${at.toISOString().replace(/:/g, '-')}.bak`
}

// ─── Deadlines ────────────────────────────────────────────────────────────────────

export type Raced<T> = { ok: true; value: T } | { ok: false; reason: 'aborted' | 'timeout' }

/**
 * `p`, or why we stopped waiting for it: the signal aborted or `timeoutMs` passed. SFTP
 * requests cannot be cancelled one by one, so the caller ends the channel on a loss;
 * `onLate` gets a value that arrives after that (a channel opened too late, to close it).
 * A rejection of `p` before the deadline rejects.
 */
export function raceDeadline<T>(
  p: Promise<T>,
  opts: { signal?: AbortSignal; timeoutMs: number; onLate?: (value: T) => void }
): Promise<Raced<T>> {
  const { signal, onLate } = opts
  let lost = false
  p.then(
    (v) => {
      if (lost) onLate?.(v)
    },
    () => undefined
  )
  if (signal?.aborted) {
    lost = true
    return Promise.resolve({ ok: false, reason: 'aborted' })
  }
  return new Promise<Raced<T>>((resolve, reject) => {
    const timer = setTimeout(() => settle({ ok: false, reason: 'timeout' }), Math.max(1, opts.timeoutMs))
    const onAbort = (): void => settle({ ok: false, reason: 'aborted' })
    let done = false
    function settle(r: Raced<T>): void {
      if (done) return
      done = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      if (!r.ok) lost = true
      resolve(r)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    p.then(
      (value) => settle({ ok: true, value }),
      (e) => {
        if (done) return
        done = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        reject(e)
      }
    )
  })
}

// ─── Upload housekeeping ──────────────────────────────────────────────────────────

/** Where one runScript call put its script: `<base>/<dir>/<file>`, all three created by us. */
export interface UploadSite {
  /** `~/.argos-ops`, shared by every call; removed only when empty. */
  base: string
  /** The call's own random folder. */
  dir: string
  file: string
}

/** The two removals cleanup needs. 'gone' also covers a path that was never there. */
export interface UploadRemover {
  unlink(path: string): Promise<'gone' | 'failed'>
  rmdir(path: string): Promise<'gone' | 'failed'>
}

/**
 * Remove one call's file and folder, then the shared parent when it is empty (rmdir
 * refuses a folder with anything in it, which is what keeps us off files we did not put
 * there). True once the call's folder is gone.
 */
export async function removeUpload(fs: UploadRemover, site: UploadSite): Promise<boolean> {
  await fs.unlink(site.file)
  if ((await fs.rmdir(site.dir)) !== 'gone') return false
  await fs.rmdir(site.base)
  return true
}

/** Every site in turn, split into what is gone and what is still on the host. */
export async function sweepUploads(fs: UploadRemover, sites: UploadSite[]): Promise<{ removed: UploadSite[]; left: UploadSite[] }> {
  const removed: UploadSite[] = []
  const left: UploadSite[] = []
  for (const site of sites) ((await removeUpload(fs, site)) ? removed : left).push(site)
  return { removed, left }
}

export interface UploadLeftovers {
  add(hostId: string, site: UploadSite): void
  remove(hostId: string, site: UploadSite): void
  of(hostId: string): UploadSite[]
}

/** Uploads not yet confirmed removed, per host, so the end of the run can try again. */
export function makeUploadLeftovers(): UploadLeftovers {
  const byHost = new Map<string, Map<string, UploadSite>>()
  return {
    add(hostId, site) {
      let m = byHost.get(hostId)
      if (!m) byHost.set(hostId, (m = new Map()))
      m.set(site.dir, site)
    },
    remove(hostId, site) {
      const m = byHost.get(hostId)
      if (!m) return
      m.delete(site.dir)
      if (m.size === 0) byHost.delete(hostId)
    },
    of(hostId) {
      return [...(byHost.get(hostId)?.values() ?? [])]
    }
  }
}

// ─── Per-host FIFO queue ──────────────────────────────────────────────────────────

export interface HostQueue {
  /** Run fn after every earlier call on this host has settled. Hosts never wait on each other. */
  run<T>(hostId: string, fn: () => Promise<T>): Promise<T>
  /** Calls on this host that a new call would wait behind (running + waiting). */
  queuedBehind(hostId: string): number
}

/**
 * One promise chain per host. The chain link swallows the previous result, so a rejected
 * fn ends its own call and never blocks the next one. Empty chains are dropped so a long
 * session does not keep one entry per host it ever touched.
 */
export function makeHostQueue(): HostQueue {
  const tails = new Map<string, Promise<void>>()
  const pending = new Map<string, number>()
  return {
    run<T>(hostId: string, fn: () => Promise<T>): Promise<T> {
      const prev = tails.get(hostId) ?? Promise.resolve()
      pending.set(hostId, (pending.get(hostId) ?? 0) + 1)
      const result = prev.then(() => fn())
      const done = (): void => {
        const n = (pending.get(hostId) ?? 1) - 1
        if (n <= 0) pending.delete(hostId)
        else pending.set(hostId, n)
        if (tails.get(hostId) === tail) tails.delete(hostId)
      }
      const tail: Promise<void> = result.then(done, done)
      tails.set(hostId, tail)
      return result
    },
    queuedBehind(hostId: string): number {
      return pending.get(hostId) ?? 0
    }
  }
}

// ─── Executor ─────────────────────────────────────────────────────────────────────

/**
 * A signal that aborts when any of the inputs does (AbortSignal.any is not in Node 20's
 * types). `dispose` detaches it: the app-wide signal lives for the whole session, and a
 * listener left on it per call would pile up for as long as the app runs.
 */
export function anySignal(signals: AbortSignal[]): { signal: AbortSignal; dispose: () => void } {
  const ctl = new AbortController()
  const off: (() => void)[] = []
  const dispose = (): void => {
    for (const f of off.splice(0)) f()
  }
  for (const s of signals) {
    if (s.aborted) {
      ctl.abort(s.reason)
      return { signal: ctl.signal, dispose }
    }
  }
  for (const s of signals) {
    const onAbort = (): void => {
      dispose()
      ctl.abort(s.reason)
    }
    s.addEventListener('abort', onAbort, { once: true })
    off.push(() => s.removeEventListener('abort', onAbort))
  }
  return { signal: ctl.signal, dispose }
}

export interface OpsExecutor {
  /**
   * The backend with the app-wide abort folded into every exec/runScript/read/list/write
   * signal. It is NOT
   * serialised itself: wrap each call (or a group of calls that must stay together, like
   * a read then a write) in `run`. Calling `run` from inside `run` on the same host
   * deadlocks, so never nest.
   */
  backend: OpsBackend
  run<T>(hostId: string, fn: () => Promise<T>): Promise<T>
  queuedBehind(hostId: string): number
  /** End every in-flight exec/runScript/read/list/write on every host (app quit, "stop all"). */
  abortAll(reason?: string): void
}

/** Wraps a backend with per-host serialisation (one call at a time per host, FIFO) and an app-wide abort fan-out. */
export function createExecutor(backend: OpsBackend): OpsExecutor {
  const queue = makeHostQueue()
  let app = new AbortController()
  /** The call's signal (if any) and the app-wide one, as one. */
  const withAppSignal = async <T>(signal: AbortSignal | undefined, call: (s: AbortSignal) => Promise<T>): Promise<T> => {
    const linked = anySignal(signal ? [signal, app.signal] : [app.signal])
    try {
      return await call(linked.signal)
    } finally {
      linked.dispose()
    }
  }
  const withApp = (opts: ExecOpts, call: (o: ExecOpts) => Promise<ExecResult>): Promise<ExecResult> =>
    withAppSignal(opts.signal, (signal) => call({ ...opts, signal }))
  const wrapped: OpsBackend = {
    exec: (hostId, argv, opts) => withApp(opts, (o) => backend.exec(hostId, argv, o)),
    read: (hostId, path, maxBytes, signal) => withAppSignal(signal, (s) => backend.read(hostId, path, maxBytes, s)),
    list: (hostId, path, signal) => withAppSignal(signal, (s) => backend.list(hostId, path, s)),
    write: (hostId, path, content, backup, signal) => withAppSignal(signal, (s) => backend.write(hostId, path, content, backup, s)),
    runScript: (hostId, name, content, args, opts, hooks) =>
      withApp(opts, (o) => backend.runScript(hostId, name, content, args, o, hooks)),
    reachable: (hostId, timeoutMs) => backend.reachable(hostId, timeoutMs),
    // Not tied to the app-wide abort: cleanup is what runs after a Stop.
    removeUploads: (hostId) => backend.removeUploads(hostId),
    hold: (hostId, owner) => backend.hold?.(hostId, owner),
    release: (owner) => backend.release?.(owner)
  }
  return {
    backend: wrapped,
    run: (hostId, fn) => queue.run(hostId, fn),
    queuedBehind: (hostId) => queue.queuedBehind(hostId),
    abortAll(reason = 'aborted') {
      // A fresh controller, so calls made after the abort (a new run) are not born dead.
      const old = app
      app = new AbortController()
      old.abort(reason)
    }
  }
}

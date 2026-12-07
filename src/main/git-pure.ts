// Parsers for git's NUL-separated (-z) output. With -z git does not C-quote odd file
// names ("caf\303\251.txt") and does not join renames with " -> ", so spaces, accents
// and arrows in a name all arrive intact.

export interface PorcelainEntry {
  /** Index and worktree status letters (the two XY columns). */
  index: string
  worktree: string
  /** The current path; for a rename or copy, the destination. */
  path: string
  /** The source path of a rename or copy. */
  origPath?: string
}

/** `git status --porcelain=v1 -z`: `XY path\0`, and for R/C a second field `orig\0`. */
export function parsePorcelainZ(stdout: string): PorcelainEntry[] {
  const out: PorcelainEntry[] = []
  const fields = stdout.split('\0')
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i]
    if (f.length < 4) continue // the empty tail after the last NUL, or noise
    const index = f[0]
    const worktree = f[1]
    const entry: PorcelainEntry = { index, worktree, path: f.slice(3) }
    // The rename/copy letter can sit on either side (staged or not).
    if (index === 'R' || index === 'C' || worktree === 'R' || worktree === 'C') {
      const orig = fields[++i]
      if (orig) entry.origPath = orig
    }
    out.push(entry)
  }
  return out
}

export interface NumstatEntry {
  added: number
  deleted: number
  binary: boolean
}

/**
 * `git diff --numstat -z` keyed by path. A rename is `A\tD\t\0old\0new\0` (empty path
 * field, then both names); it is keyed by the new path, the one status names. Binaries
 * print `-` for both counts.
 */
export function parseNumstat(stdout: string): Map<string, NumstatEntry> {
  const out = new Map<string, NumstatEntry>()
  const fields = stdout.split('\0')
  for (let i = 0; i < fields.length; i++) {
    const m = /^(-|\d+)\t(-|\d+)\t([\s\S]*)$/.exec(fields[i])
    if (!m) continue
    let p = m[3]
    if (p === '') {
      i += 2 // old, new
      p = fields[i] ?? ''
    }
    if (!p) continue
    const binary = m[1] === '-' && m[2] === '-'
    out.set(p, { added: binary ? 0 : Number(m[1]), deleted: binary ? 0 : Number(m[2]), binary })
  }
  return out
}

/**
 * Options on every git call. quotePath=false keeps accented names readable in the text we
 * do not parse (patches). fsmonitor=false because a repository's own `core.fsmonitor`
 * names a command that `status` and `diff` would run, and the folder is not ours.
 *
 * Not reachable from the subcommands Argos runs (rev-parse, status, rev-list, diff, show,
 * ls-files, config --get, log), so not overridden: hooks (only commit, checkout, merge and
 * friends fire them), core.sshCommand and credential helpers (nothing contacts a remote;
 * `@{u}` is a local ref), core.pager (stdout is a pipe, never paged), core.editor, and
 * aliases (git does not let an alias shadow a built-in, and no user text is a subcommand).
 */
export const GIT_PREFIX = ['-c', 'core.quotePath=false', '-c', 'core.fsmonitor=false']

/**
 * The argv for one git call. `diff` and `show` get `--no-ext-diff --no-textconv`: the
 * repository's `diff.external` and textconv drivers are commands it chooses.
 */
export function gitArgv(args: string[]): string[] {
  const [sub, ...rest] = args
  const flags = sub === 'diff' || sub === 'show' ? ['--no-ext-diff', '--no-textconv'] : []
  return [...GIT_PREFIX, ...(sub === undefined ? [] : [sub]), ...flags, ...rest]
}

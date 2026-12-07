import * as path from 'path'

/**
 * Finding a program by name without ever looking in a folder someone else controls.
 *
 * On Windows, starting a program by bare name (`execFile('git', …, { cwd })`) tries `cwd`
 * first, and a process that was given no `cwd` tries its own working directory first. A
 * `git.exe` committed in a cloned repository then runs as soon as Argos shows that
 * project. So the name is turned into an absolute path from the PATH entries alone, and
 * the program is started by that path.
 */

export interface ExeLookupDeps {
  /** The PATH value, as the platform spells it. */
  path: string | undefined
  /** PATHEXT; only read on Windows. */
  pathExt: string | undefined
  platform: NodeJS.Platform
  /** True when `file` is a regular file (and, off Windows, executable). */
  exists: (file: string) => boolean
}

export type ExeLookup = { ok: true; path: string } | { ok: false; error: string }

const BACKSLASH = String.fromCharCode(92)

/** What Windows tries when PATHEXT is unset. */
const DEFAULT_PATHEXT = '.COM;.EXE;.BAT;.CMD'

/** The absolute PATH entries, in order: empty, quoted-empty and relative ones are dropped,
 *  since a relative entry (`.`, `bin`) means "the current directory" in disguise. */
export function pathDirs(value: string | undefined, platform: NodeJS.Platform): string[] {
  const win = platform === 'win32'
  const isAbs = win ? path.win32.isAbsolute : path.posix.isAbsolute
  const out: string[] = []
  for (const raw of (value ?? '').split(win ? ';' : ':')) {
    // Windows allows a quoted entry (`"C:\Program Files\x"`).
    const dir = win ? raw.trim().replace(/^"(.*)"$/, '$1') : raw
    if (dir && isAbs(dir)) out.push(dir)
  }
  return out
}

/** The extensions to try after a bare name, upper-cased, in PATHEXT order. */
export function pathExts(value: string | undefined): string[] {
  const list = (value && value.trim() ? value : DEFAULT_PATHEXT)
    .split(';')
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e.startsWith('.') && e.length > 1)
  return [...new Set(list)]
}

export function resolveExe(name: string, deps: ExeLookupDeps): ExeLookup {
  const notFound: ExeLookup = { ok: false, error: `${name} was not found on PATH` }
  // A name with a folder in it is not a lookup: the caller meant a specific file.
  if (!name || name.includes('/') || name.includes(BACKSLASH)) return { ok: false, error: `${name || '(empty)'} is not a bare program name` }
  const win = deps.platform === 'win32'
  const join = win ? path.win32.join : path.posix.join
  const exts = win ? pathExts(deps.pathExt) : []
  // A name that already ends in one of the extensions is tried as given only.
  const lower = name.toLowerCase()
  const names = win && !exts.some((e) => lower.endsWith(e)) ? exts.map((e) => name + e) : [name]
  for (const dir of pathDirs(deps.path, deps.platform)) {
    for (const n of names) {
      const full = join(dir, n)
      if (deps.exists(full)) return { ok: true, path: full }
    }
  }
  return notFound
}

/** A resolver that remembers what it found. A miss is not remembered: a program
 *  installed while Argos runs should be found on the next ask. */
export function createExeResolver(deps: () => ExeLookupDeps): (name: string) => ExeLookup {
  const found = new Map<string, string>()
  return (name) => {
    const hit = found.get(name)
    if (hit) return { ok: true, path: hit }
    const res = resolveExe(name, deps())
    if (res.ok) found.set(name, res.path)
    return res
  }
}

/** The extensions `CreateProcess` can start without a shell: a `.cmd` or `.bat` shim
 *  needs cmd.exe (and fails with EINVAL if spawned directly). */
export function spawnablePathExt(value: string | undefined): string {
  return pathExts(value)
    .filter((e) => e === '.exe' || e === '.com')
    .join(';')
}

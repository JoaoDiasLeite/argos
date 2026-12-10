import * as fs from 'fs'
import * as path from 'path'
import { createExeResolver, spawnablePathExt, type ExeLookup, type ExeLookupDeps } from './local-exe-pure'

/**
 * Absolute paths for programs Argos starts by name. See local-exe-pure.ts for why the
 * lookup must never include the current directory or a child's `cwd`.
 *
 * Deliberately NOT done by setting NoDefaultCurrentDirectoryInExePath on process.env: the
 * chat shells inherit Argos's environment, and that variable changes how the user's own
 * cmd.exe resolves names. `lockedExeEnv` is for the children Argos itself starts.
 */

function isFile(file: string): boolean {
  try {
    if (!fs.statSync(file).isFile()) return false
    if (process.platform !== 'win32') fs.accessSync(file, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

function deps(pathExt: (v: string | undefined) => string | undefined): ExeLookupDeps {
  return {
    // Windows env names are case-insensitive in the process block, but not in a spread copy.
    path: process.env.PATH ?? process.env.Path,
    pathExt: pathExt(process.env.PATHEXT),
    platform: process.platform,
    exists: isFile
  }
}

/** For a program Argos starts itself: only what can be spawned without a shell. */
const spawnable = createExeResolver(() => deps(spawnablePathExt))
/** For "is it installed?" questions: every PATHEXT extension counts, `.cmd` shims too. */
const installed = createExeResolver(() => deps((v) => v))

/** Absolute path of a program to start, or a failure; never the bare name. */
export function findExe(name: string): ExeLookup {
  return spawnable(name)
}

/** Whether `name` is on PATH in any form the user's shell would run. */
export function isOnPath(name: string): boolean {
  return installed(name).ok
}

/**
 * The lookup a spawn site wants. Only Windows needs it: elsewhere the current directory is
 * not on the search path, so the bare name stays (and a PATH set after startup still works).
 */
export function startExe(name: string): ExeLookup {
  if (process.platform !== 'win32' || path.win32.isAbsolute(name)) return { ok: true, path: name }
  return findExe(name)
}

/**
 * What to hand to execFile/spawn for `name`: the absolute path on Windows. When the program
 * is not on PATH this is an absolute path that does not exist, so the spawn fails with
 * ENOENT (which every caller already reads as "not installed") instead of searching the
 * current directory.
 */
export function exeForSpawn(name: string): string {
  const res = startExe(name)
  return res.ok ? res.path : path.win32.join(systemRoot(), 'System32', 'argos-not-on-path', name)
}

/** %SystemRoot%; forward slashes are fine, path.win32 turns them into backslashes. */
function systemRoot(): string {
  return process.env.SystemRoot || process.env.windir || 'C:/Windows'
}

/**
 * A Windows system program, by its place under %SystemRoot%\System32 (`wsl.exe`,
 * `WindowsPowerShell\v1.0\powershell.exe`). Not looked up: these live in one known folder,
 * and a lookup could only find a planted copy. Elsewhere the bare name stands.
 */
export function systemExe(rel: string): string {
  if (process.platform !== 'win32') return rel
  return path.win32.join(systemRoot(), 'System32', rel)
}

/** The Windows PowerShell 5.1 that ships with the system. */
export function powershellExe(): string {
  return process.platform === 'win32' ? systemExe('WindowsPowerShell/v1.0/powershell.exe') : 'powershell.exe'
}

/** `env` for a child Argos starts non-interactively, with the current-directory lookup
 *  turned off as a second lock behind the absolute path. Keeps the rest of the environment. */
export function lockedExeEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...env, NoDefaultCurrentDirectoryInExePath: '1' }
}

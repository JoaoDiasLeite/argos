import * as fs from 'fs'
import * as path from 'path'
import { randomUUID } from 'crypto'
import { SECRET_FILE_MODE, tightenPlan } from './secret-files-pure'

/** The fs calls the writers use, so a test can record the arguments (modes) they pass. */
export interface PrivateFs {
  writeFileSync(file: string, data: string | Buffer, options: { flag: string; mode: number }): void
  renameSync(from: string, to: string): void
  unlinkSync(file: string): void
}

/**
 * Write a secret-bearing file atomically and privately. The temp file is created with
 * the mode (`wx`, a fresh name, so a leftover cannot keep an older, wider mode) before
 * any content is written, then renamed over the target: the secret is never on disk
 * readable by others, not even for a moment, and a file that was wider is replaced by one
 * that is not. On Windows `mode` is ignored, which is fine: the profile's ACLs apply.
 */
export function writePrivateFileAtomic(
  file: string,
  data: string | Buffer,
  fsx: PrivateFs = fs,
  mode = SECRET_FILE_MODE
): void {
  const tmp = `${file}.${randomUUID()}.tmp`
  try {
    fsx.writeFileSync(tmp, data, { flag: 'wx', mode })
    fsx.renameSync(tmp, file)
  } catch (e) {
    try {
      fsx.unlinkSync(tmp)
    } catch {
      // Never made, or already renamed.
    }
    throw e
  }
}

export interface TightenFs {
  existsSync(p: string): boolean
  chmodSync(p: string, mode: number): void
}

/**
 * Startup: chmod the known secret files and private folders that exist (not the whole
 * tree), so a file an older version wrote with the default mode stops being readable by
 * other local users before its next write. POSIX only; a failure is logged, never fatal.
 */
export function tightenSecretFiles(
  userData: string,
  fsx: TightenFs = fs,
  platform: string = process.platform,
  log: (msg: string) => void = (m) => console.warn(m)
): void {
  for (const step of tightenPlan(platform)) {
    const p = step.rel ? path.join(userData, step.rel) : userData
    try {
      if (fsx.existsSync(p)) fsx.chmodSync(p, step.mode)
    } catch (e) {
      log(`[secrets] could not restrict ${p}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
}

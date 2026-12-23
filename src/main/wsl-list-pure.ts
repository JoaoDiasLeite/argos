/**
 * Reading `wsl.exe --list` output without depending on the language of Windows.
 *
 * wsl.exe writes UTF-16LE (with NULs between the letters if read as UTF-8, and sometimes
 * a BOM), and every word it prints other than the distro names — the header labels, the
 * STATE value, the "no distributions" notice — is localised. So nothing here compares
 * against an English word: a data row is recognised by its shape (a name, a state of one
 * or more words, a single-digit version), and "is it running" comes from a separate
 * `--running --quiet` list, which holds nothing but names.
 */

export interface WslListRow {
  name: string
  isDefault: boolean
  /** The localised STATE text, kept only for the fallback in `resolveRunning`. */
  state: string
}

/** Decode wsl.exe output: UTF-16LE (BOM or not) when it looks like it, UTF-8 otherwise. */
export function decodeWslOutput(buf: Buffer): string {
  if (!buf.length) return ''
  const utf16 =
    (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) ||
    // No BOM: ASCII text in UTF-16LE has a NUL in every odd position.
    (buf.length >= 4 && buf[1] === 0 && buf[3] === 0)
  const text = utf16 ? buf.toString('utf16le') : buf.toString('utf8')
  // A BOM that survived decoding, and stray NULs from a half-converted stream.
  return text.replace(/^﻿/, '').replace(/\0/g, '')
}

/**
 * The distros in `wsl --list --verbose` output. A row is NAME, STATE (one or more words:
 * pt-PT prints "Em execução"), VERSION (1 or 2); the default distro's row starts with `*`.
 * The header, usage text and notices do not end in a lone 1 or 2 and are skipped.
 */
export function parseDistroList(text: string): WslListRow[] {
  const rows: WslListRow[] = []
  for (const line of text.replace(/^﻿/, '').replace(/\0/g, '').split(/\r?\n/)) {
    const raw = line.trim()
    if (!raw) continue
    const isDefault = raw.startsWith('*')
    const cols = (isDefault ? raw.slice(1) : raw).trim().split(/\s+/)
    if (cols.length < 3 || !/^[12]$/.test(cols[cols.length - 1])) continue
    rows.push({ name: cols[0], isDefault, state: cols.slice(1, -1).join(' ') })
  }
  return rows
}

/**
 * The known distro names that appear in `wsl --list --running --quiet` output. Only exact
 * matches count, so a localised "there are no running distributions" notice can never be
 * mistaken for a name.
 */
export function parseRunningNames(text: string, known: string[]): Set<string> {
  const knownSet = new Set(known)
  const out = new Set<string>()
  for (const line of text.replace(/^﻿/, '').replace(/\0/g, '').split(/\r?\n/)) {
    const name = line.trim().replace(/^\*\s*/, '')
    if (knownSet.has(name)) out.add(name)
  }
  return out
}

/**
 * Which rows are running. `runningNames` is null when the running list could not be read
 * (an old wsl.exe, a timeout); then the English word is the only hint left, and a miss
 * errs toward "not running", which is the side that never wakes a distro.
 */
export function resolveRunning(rows: WslListRow[], runningNames: Set<string> | null): Set<string> {
  if (runningNames) return runningNames
  return new Set(rows.filter((r) => r.state === 'Running').map((r) => r.name))
}

/**
 * The distros a probe may touch. A background poll (`wake` false) takes only those already
 * running, because even reading a distro's files over the UNC share boots a stopped one;
 * a user action (`wake` true) takes all of them.
 */
export function distrosToProbe<T extends { name: string; running: boolean }>(
  distros: T[],
  opts: { wake: boolean; skip: ReadonlySet<string>; hidden: ReadonlySet<string> }
): T[] {
  return distros.filter(
    (d) => !opts.skip.has(d.name) && !opts.hidden.has(d.name) && (opts.wake || d.running)
  )
}

/**
 * A per-distro answer cache for probes that each start a `wsl.exe` (resolving $HOME, for
 * one). An answer is kept `okMs`; a failure, which for a distro that cannot start means a
 * full timeout, is kept `failMs` so one broken distro does not cost that wait again on the
 * next read a moment later. Callers asking for the same distro at the same time share one
 * probe instead of starting one each.
 */
export function probeCache<T>(
  probe: (distro: string) => Promise<T | null>,
  opts: { okMs: number; failMs: number; now?: () => number }
): (distro: string) => Promise<T | null> {
  const now = opts.now ?? Date.now
  const kept = new Map<string, { value: T | null; at: number }>()
  const inFlight = new Map<string, Promise<T | null>>()
  return (distro) => {
    const hit = kept.get(distro)
    if (hit && now() - hit.at < (hit.value === null ? opts.failMs : opts.okMs)) return Promise.resolve(hit.value)
    const pending = inFlight.get(distro)
    if (pending) return pending
    const run = Promise.resolve()
      .then(() => probe(distro))
      .catch(() => null)
      .then((value) => {
        kept.set(distro, { value, at: now() })
        inFlight.delete(distro)
        return value
      })
    inFlight.set(distro, run)
    return run
  }
}

/**
 * Runs `probe` for every distro at once and pairs each with its answer, in the order the
 * distros came in. One slow or stopped distro then delays the whole read by its own wait
 * only, instead of adding it to every distro listed after it.
 */
export function probeAll<D extends { name: string }, T>(
  distros: D[],
  probe: (distro: string) => Promise<T>
): Promise<Array<{ distro: D; value: T }>> {
  return Promise.all(distros.map(async (distro) => ({ distro, value: await probe(distro.name) })))
}

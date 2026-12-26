import { execFile } from 'child_process'
import { isProviderEnabled } from './config'
import { forSpawn, resolveAgy } from './providers/cli-resolve'
import type { ToolLimits } from '../shared/ipc-contract'
import { AGY_ACCOUNT_ID, agyBadgeUsage, agyLimits, agyStatusFrom, type AgyAccountUsage, type AgyStatus, type AgyUsageRun } from './agy-usage-pure'

// Antigravity's status and plan-usage badge: the `agy` analog of codex-usage.ts. One
// `agy usage --json` answers both questions (is it installed and signed in, and how far
// into its quota is it), starts no conversation and spends no quota. The reading of its
// output is in agy-usage-pure.ts.

const CACHE_TTL_MS = 5 * 60_000
// A status that is not "signed in" is asked again soon: the user is likely in the middle
// of installing agy or signing in, and five minutes of a stale warning would read as the
// sign-in not having worked.
const NEGATIVE_TTL_MS = 10_000
// It answers in about a second; the room is for a cold start behind an antivirus scan.
const RUN_TIMEOUT_MS = 15_000

let cache: { at: number; status: AgyStatus } | null = null
let inflight: Promise<AgyStatus> | null = null
/** When a run last answered for itself; a stale status still carries that run's windows. */
let readAt: number | null = null

/** Never rejects: every way of failing is a run the pure side knows how to read. */
function runUsage(): Promise<AgyUsageRun> {
  const { command, prefixArgs } = forSpawn(resolveAgy())
  return new Promise((resolve) => {
    try {
      execFile(
        command,
        [...prefixArgs, 'usage', '--json'],
        { timeout: RUN_TIMEOUT_MS, windowsHide: true, maxBuffer: 1024 * 1024 },
        (err, stdout) => {
          const notFound = !!err && (err as NodeJS.ErrnoException).code === 'ENOENT'
          resolve({ notFound, exitedOk: !err, stdout: typeof stdout === 'string' ? stdout : '' })
        }
      )
    } catch {
      // execFile itself throws on a path it cannot start at all (EINVAL on a .cmd shim).
      resolve({ notFound: false, exitedOk: false, stdout: '' })
    }
  })
}

/**
 * Whether Antigravity is installed and signed in, with its quota windows. Cached for
 * CACHE_TTL_MS while signed in (NEGATIVE_TTL_MS otherwise); `force` asks again now. With
 * Antigravity switched off in Settings nothing is started and nothing is cached, so
 * switching it back on reads fresh.
 */
export async function getAgyStatus(force = false): Promise<AgyStatus> {
  if (!isProviderEnabled('gemini')) return { installed: true, loggedIn: false, windows: [] }
  if (!force && cache) {
    const ttl = cache.status.loggedIn && !cache.status.stale ? CACHE_TTL_MS : NEGATIVE_TTL_MS
    if (Date.now() - cache.at < ttl) return cache.status
  }
  if (inflight) return inflight
  inflight = runUsage()
    .then((run) => {
      const status = agyStatusFrom(run, cache?.status ?? null)
      cache = { at: Date.now(), status }
      if (!status.stale) readAt = cache.at
      return status
    })
    .finally(() => {
      inflight = null
    })
  return inflight
}

/** The badge, keyed by account id as Codex's is: one entry, or none when there is no number. */
export async function getAgyAccountsUsage(force = false): Promise<Record<string, AgyAccountUsage>> {
  if (!isProviderEnabled('gemini')) return {}
  const status = await getAgyStatus(force)
  const usage = status.loggedIn ? agyBadgeUsage(status.windows) : null
  return usage ? { [AGY_ACCOUNT_ID]: usage } : {}
}

/** Every quota window, for the Usage view; empty with Antigravity switched off. */
export async function getAgyLimits(force = false): Promise<ToolLimits[]> {
  if (!isProviderEnabled('gemini')) return []
  const status = await getAgyStatus(force)
  return [agyLimits(status, readAt)]
}

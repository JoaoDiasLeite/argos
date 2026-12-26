import type { ToolLimits } from '../shared/ipc-contract'

/**
 * What `agy usage --json` says, read into the shapes the app shows. Pure: no process is
 * started here (agy-usage.ts does that) and only types are imported.
 *
 * The output, as measured on agy 1.5.23, is one JSON object:
 *
 *   { "status": "SUCCESS",
 *     "command": { "name": "usage", "data": { "groups": [
 *       { "name": "Gemini Models", "buckets": [
 *         { "id": "gemini-weekly", "window": "weekly", "remaining_fraction": 0.949,
 *           "reset_time": "2026-12-09T20:15:40Z" },
 *         { "id": "gemini-5h", "window": "5h", "remaining_fraction": 1,
 *           "reset_time": "2026-12-03T14:21:27Z" } ] },
 *       { "name": "Claude and GPT models", "buckets": [ { "id": "3p-weekly", … }, … ] } ] } } }
 *
 * The groups are under `command.data`, not at the root. A bucket that was never used
 * carries the epoch (`1970-01-01T00:00:00Z`) as its reset time, which is no time at all.
 */

/** One quota window of the Antigravity account. */
export interface AgyUsageWindow {
  /** The bucket's own id: `gemini-5h`, `gemini-weekly`, `3p-5h`, `3p-weekly`. */
  id: string
  /** The group it belongs to, as agy names it ("Gemini Models"). */
  group: string
  /** 0 to 100: how much of the window is used. */
  utilization: number
  /** ISO 8601, absent for a window that has not started. */
  resetsAt?: string
  /** The window's length, when its name says it. */
  windowMinutes?: number
}

/** The one number the sidebar and Home show, in the shape Codex's badge already has. */
export interface AgyAccountUsage {
  utilization: number
  resetsAt?: string
  windowMinutes?: number
}

const WINDOW_MINUTES: Record<string, number> = { '5h': 300, weekly: 7 * 24 * 60 }

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** A reset time worth showing: a real date, and not the epoch an unused bucket carries. */
function resetTime(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  const ms = Date.parse(v)
  // Anything in the first day of 1970 is the placeholder, whatever the time zone wrote.
  if (!Number.isFinite(ms) || ms < 24 * 60 * 60 * 1000) return undefined
  return new Date(ms).toISOString()
}

/**
 * The windows in an `agy usage --json` answer, or null when the text is not that answer
 * (not JSON, another status, no groups). A bucket with no usable fraction is left out.
 */
export function parseAgyUsage(stdout: string): AgyUsageWindow[] | null {
  const start = stdout.indexOf('{')
  if (start < 0) return null
  let root: unknown
  try {
    root = JSON.parse(stdout.slice(start))
  } catch {
    return null
  }
  if (!isRecord(root) || root.status !== 'SUCCESS') return null
  const command = root.command
  const data = isRecord(command) ? command.data : undefined
  const groups = isRecord(data) ? data.groups : undefined
  if (!Array.isArray(groups)) return null

  const windows: AgyUsageWindow[] = []
  for (const group of groups) {
    if (!isRecord(group) || !Array.isArray(group.buckets)) continue
    const groupName = typeof group.name === 'string' ? group.name : ''
    for (const bucket of group.buckets) {
      if (!isRecord(bucket) || typeof bucket.id !== 'string' || !bucket.id) continue
      const remaining = bucket.remaining_fraction
      if (typeof remaining !== 'number' || !Number.isFinite(remaining)) continue
      const used = Math.round((1 - Math.min(1, Math.max(0, remaining))) * 100)
      const resetsAt = resetTime(bucket.reset_time)
      const windowMinutes = typeof bucket.window === 'string' ? WINDOW_MINUTES[bucket.window] : undefined
      windows.push({
        id: bucket.id,
        group: groupName,
        utilization: used,
        ...(resetsAt ? { resetsAt } : {}),
        ...(windowMinutes ? { windowMinutes } : {})
      })
    }
  }
  return windows
}

/**
 * The badge: the Gemini five-hour window, as Claude's badge is its five-hour one. The
 * weekly window stands in when agy reports no five-hour one. Null when neither is there.
 */
export function agyBadgeUsage(windows: readonly AgyUsageWindow[]): AgyAccountUsage | null {
  const w = windows.find((x) => x.id === 'gemini-5h') ?? windows.find((x) => x.id === 'gemini-weekly')
  if (!w) return null
  return {
    utilization: w.utilization,
    ...(w.resetsAt ? { resetsAt: w.resetsAt } : {}),
    ...(w.windowMinutes ? { windowMinutes: w.windowMinutes } : {})
  }
}

/** How one `agy usage --json` run ended, as agy-usage.ts saw it. */
export interface AgyUsageRun {
  /** The binary was not found at all. */
  notFound: boolean
  /** The process ended with exit code 0. */
  exitedOk: boolean
  stdout: string
}

export interface AgyStatus {
  installed: boolean
  loggedIn: boolean
  /** True when this run could not say, and `loggedIn` is what the last good run said. */
  stale?: boolean
  windows: AgyUsageWindow[]
}

/**
 * Whether Antigravity is installed and signed in, from one run and the status before it.
 *
 * - Not found: not installed.
 * - An answer with its windows, or any clean exit: signed in. A clean exit whose output is
 *   not the shape above (a later agy that words it differently) still counts, so a format
 *   change costs the badge and not the account.
 * - Anything else (a non-zero exit, a timeout) cannot tell signed out from offline: what a
 *   signed-out agy prints was never seen, since its login is the machine's keyring. The
 *   last known answer is kept, marked stale; with none, it is shown as not signed in, as a
 *   Codex account whose lookup fails is.
 */
export function agyStatusFrom(run: AgyUsageRun, previous: AgyStatus | null): AgyStatus {
  if (run.notFound) return { installed: false, loggedIn: false, windows: [] }
  const windows = parseAgyUsage(run.stdout)
  if (windows) return { installed: true, loggedIn: true, windows }
  if (run.exitedOk) return { installed: true, loggedIn: true, windows: [] }
  if (previous?.installed) return { installed: true, loggedIn: previous.loggedIn, stale: true, windows: previous.windows }
  return { installed: true, loggedIn: false, windows: [] }
}

/** Antigravity has one machine-wide login, listed as this one account. */
export const AGY_ACCOUNT_ID = 'default'

/** Every window, for the Usage view. `readAt` is when the windows in `status` were read. */
export function agyLimits(status: AgyStatus, readAt: number | null): ToolLimits {
  const state = !status.installed ? 'not-installed' : !status.loggedIn ? 'unclear' : status.stale ? 'failed' : 'ok'
  const known = state === 'ok' || state === 'failed'
  return {
    provider: 'gemini',
    accountId: AGY_ACCOUNT_ID,
    accountName: 'Antigravity',
    isDefault: true,
    state,
    readAt: known ? readAt : null,
    windows: known
      ? status.windows.map((w) => ({
          id: w.id,
          group: w.group,
          utilization: w.utilization,
          ...(w.windowMinutes ? { minutes: w.windowMinutes } : {}),
          ...(w.resetsAt ? { resetsAt: w.resetsAt } : {})
        }))
      : []
  }
}

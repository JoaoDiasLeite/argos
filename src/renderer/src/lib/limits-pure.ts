import type { AccountPlanUsage, LimitState, LimitWindow, PlanStatus, PlanUsageReport, ProviderId, ToolLimits } from '../types'

/**
 * What the Usage view's cards say about a limit: how far into its time a window is,
 * whether it lasts until the reset at the pace so far, and which one needs attention.
 * Every function takes the clock, so the same reading ages correctly on screen.
 */

const MIN = 60_000

export type Level = 'ok' | 'warn' | 'err'
export type Pace = { lasts: true } | { lasts: false; endsAt: number }

// ── Claude's report in the shared shape ─────────────────────────────────────

/** "Max 5x" from `max` + `default_claude_max_5x`. */
function planName(a: AccountPlanUsage): string {
  if (!a.subscriptionType) return ''
  const base = a.subscriptionType.charAt(0).toUpperCase() + a.subscriptionType.slice(1)
  const mult = a.rateLimitTier?.match(/(\d+x)\b/)?.[1]
  return mult ? `${base} ${mult}` : base
}

function claudeMinutes(key: string): number | undefined {
  if (key === 'five_hour') return 300
  if (key.startsWith('seven_day')) return 7 * 1440
  return undefined
}

const CLAUDE_STATE: Record<PlanStatus, LimitState> = {
  ok: 'ok',
  'no-credentials': 'signed-out',
  unauthorized: 'signed-out',
  'rate-limited': 'rate-limited',
  error: 'failed'
}

/** One entry per login, the default one first. */
export function claudeLimits(report: PlanUsageReport): ToolLimits[] {
  const real = report.accounts.filter((a) => a.status !== 'no-credentials' || a.windows.length > 0)
  const accounts = real.length > 0 ? real : report.accounts.slice(0, 1)
  // `primary` falls back to any login with numbers; new chats still use the default one.
  const def = accounts.find((a) => a.isDefault) ?? accounts.find((a) => a.accountKey === report.primary) ?? accounts[0]
  return [...accounts]
    .sort((a, b) => Number(b === def) - Number(a === def))
    .map((a) => {
      const plan = planName(a)
      return {
        provider: 'claude',
        // The id the sign-in takes; a login only a WSL distro has keeps its key.
        accountId: a.accountIds?.[0] ?? (a.isDefault ? 'default' : a.accountKey),
        accountName: a.accountName,
        isDefault: a === def,
        ...(plan ? { plan } : {}),
        state: CLAUDE_STATE[a.status],
        readAt: a.status === 'ok' || a.windows.length > 0 ? (a.windowsAt ?? a.fetchedAt) : null,
        windows: a.windows.map((w) => {
          const minutes = claudeMinutes(w.key)
          return {
            id: w.key,
            label: w.label,
            utilization: w.utilization,
            ...(minutes ? { minutes } : {}),
            ...(w.resetsAt ? { resetsAt: w.resetsAt } : {})
          }
        })
      }
    })
}

// ── One window ──────────────────────────────────────────────────────────────

function resetMs(w: LimitWindow): number | null {
  const ms = w.resetsAt ? Date.parse(w.resetsAt) : NaN
  return Number.isFinite(ms) ? ms : null
}

/** The reading is older than the window's reset, so its percentage no longer holds. */
export function hasReset(w: LimitWindow, now: number): boolean {
  const reset = resetMs(w)
  return reset !== null && reset <= now
}

function elapsedMs(w: LimitWindow, now: number): number | null {
  const reset = resetMs(w)
  if (reset === null || reset <= now || !w.minutes) return null
  return Math.max(0, w.minutes * MIN - (reset - now))
}

/** 0 to 100, for the mark on the bar; null without a length and a coming reset. */
export function elapsedPct(w: LimitWindow, now: number): number | null {
  const elapsed = elapsedMs(w, now)
  return elapsed === null || !w.minutes ? null : (elapsed / (w.minutes * MIN)) * 100
}

/**
 * At the rate the window has filled so far, whether it lasts until the reset. Null when
 * there is too little to go on: nothing used, or under 5 % (or 10 minutes) of it gone.
 * The rate is the one at `readAt`: measured up to `now`, an old reading would seem to slow
 * down and drop its own warning. So `endsAt` can be past: it may have run out since.
 */
export function paceOf(w: LimitWindow, now: number, readAt: number | null): Pace | null {
  if (hasReset(w, now)) return null
  const at = Math.min(readAt ?? now, now)
  const elapsed = elapsedMs(w, at)
  const reset = resetMs(w)
  if (elapsed === null || reset === null || !w.minutes) return null
  if (w.utilization <= 0 || w.utilization >= 100) return null
  if (elapsed < Math.max(10 * MIN, w.minutes * MIN * 0.05)) return null
  const endsAt = at + ((100 - w.utilization) / w.utilization) * elapsed
  return endsAt >= reset ? { lasts: true } : { lasts: false, endsAt }
}

export function levelOf(w: LimitWindow, now: number, readAt: number | null): Level {
  if (hasReset(w, now)) return 'ok'
  if (w.utilization >= 90) return 'err'
  if (w.utilization >= 70) return 'warn'
  // The floor keeps a short burst at the start of a window from raising a warning.
  return w.utilization >= 25 && paceOf(w, now, readAt)?.lasts === false ? 'warn' : 'ok'
}

export type WindowNote =
  | { kind: 'passed' | 'usedUp' | 'unused' | 'mayBeOver' | 'near' | 'nearLasts' | 'high' | 'highLasts' | 'lasts' }
  | { kind: 'ends'; endsAt: number }

/** What a window says under its bar. Whatever `levelOf` colours is also said here in words. */
export function noteOf(w: LimitWindow, now: number, readAt: number | null): WindowNote | null {
  if (hasReset(w, now)) return { kind: 'passed' }
  if (w.utilization >= 100) return { kind: 'usedUp' }
  if (w.utilization <= 0) return { kind: 'unused' }
  const pace = paceOf(w, now, readAt)
  if (pace && !pace.lasts) return pace.endsAt <= now ? { kind: 'mayBeOver' } : { kind: 'ends', endsAt: pace.endsAt }
  const level = levelOf(w, now, readAt)
  if (level === 'err') return { kind: pace ? 'nearLasts' : 'near' }
  if (level === 'warn') return { kind: pace ? 'highLasts' : 'high' }
  return pace ? { kind: 'lasts' } : null
}

// ── Across the tools ────────────────────────────────────────────────────────

/** The account's name where its CLI has several, so a sentence says which one it means. */
export function accountToName(tool: ToolLimits, all: ToolLimits[]): string | null {
  return all.filter((t) => t.provider === tool.provider).length > 1 ? tool.accountName : null
}

/**
 * The CLIs to read again while the view stays open. Claude's report is pushed; one that is
 * signed out or missing waits for the user, rather than being started every minute.
 */
export function toRenew(read: Partial<Record<ProviderId, ToolLimits[]>>): ProviderId[] {
  return (['codex', 'gemini'] as const).filter((p) => read[p]?.some((t) => t.state === 'ok' || t.state === 'failed'))
}

export type Summary =
  | { kind: 'alert'; level: 'warn' | 'err'; tool: ToolLimits; window: LimitWindow; endsAt: number | null; room: ProviderId[] }
  /** `partial`: a limit that may matter could not be read. */
  | { kind: 'calm'; partial: boolean }
  | { kind: 'unknown' }

function hasRoom(t: ToolLimits, now: number): boolean {
  return t.isDefault && t.state === 'ok' && t.windows.length > 0 && t.windows.every((w) => !hasReset(w, now) && levelOf(w, now, t.readAt) === 'ok')
}

/**
 * It has no number that holds now. A CLI that is not installed, or a second account that is
 * signed out, has no limit to miss; one that reports no limits was read.
 */
function isUnread(t: ToolLimits, now: number): boolean {
  if (t.windows.length > 0) return t.windows.every((w) => hasReset(w, now))
  if (t.state === 'signed-out') return t.isDefault
  return t.state === 'failed' || t.state === 'unclear' || t.state === 'rate-limited'
}

/** The one limit that needs attention: the highest level, then the earliest end, then the fullest. */
export function summarize(tools: ToolLimits[], now: number): Summary {
  const live = tools.flatMap((tool) => tool.windows.filter((w) => !hasReset(w, now)).map((window) => ({ tool, window })))
  if (live.length === 0) return { kind: 'unknown' }
  const alerts = live
    .map(({ tool, window }) => {
      const pace = paceOf(window, now, tool.readAt)
      const endsAt = pace && !pace.lasts ? pace.endsAt : null
      return { tool, window, level: levelOf(window, now, tool.readAt), endsAt, order: window.utilization >= 100 ? 0 : (endsAt ?? Infinity) }
    })
    .sort(
      (a, b) =>
        Number(b.level === 'err') - Number(a.level === 'err') ||
        (a.order === b.order ? 0 : a.order - b.order) ||
        b.window.utilization - a.window.utilization
    )
  const top = alerts.find((a) => a.level !== 'ok')
  if (!top || top.level === 'ok') return { kind: 'calm', partial: tools.some((t) => isUnread(t, now)) }
  const room = [...new Set(tools.filter((t) => hasRoom(t, now)).map((t) => t.provider))]
  return { kind: 'alert', level: top.level, tool: top.tool, window: top.window, endsAt: top.endsAt, room }
}

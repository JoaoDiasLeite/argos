import type { CodexAccountUsage, LimitWindow, ToolLimits } from '../shared/ipc-contract'

/**
 * What `account/rateLimits/read` answers, read into the shapes the app shows. Pure: the
 * process is started in codex-usage.ts.
 *
 * A plan has one or two windows, `primary` and `secondary`, and the position says nothing
 * about the length: on a Free plan the primary window is 30 days.
 */

export type CodexReading =
  | { state: 'ok'; plan?: string; windows: LimitWindow[] }
  | { state: 'not-installed' | 'signed-out' | 'failed' }

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function windowFrom(id: string, v: unknown): LimitWindow | null {
  if (!isRecord(v) || typeof v.usedPercent !== 'number') return null
  return {
    id,
    utilization: v.usedPercent,
    ...(typeof v.windowDurationMins === 'number' ? { minutes: v.windowDurationMins } : {}),
    // UNIX seconds.
    ...(typeof v.resetsAt === 'number' ? { resetsAt: new Date(v.resetsAt * 1000).toISOString() } : {})
  }
}

/** As codex answers with no login: "codex account authentication required to read rate limits". */
function failureOf(error: unknown): 'signed-out' | 'failed' {
  const text = isRecord(error) && typeof error.message === 'string' ? error.message : ''
  return /authentication required/i.test(text) ? 'signed-out' : 'failed'
}

export function codexReadingFrom(msg: { result?: unknown; error?: unknown }): CodexReading {
  if (msg.error) return { state: failureOf(msg.error) }
  const limits = isRecord(msg.result) ? msg.result.rateLimits : undefined
  if (!isRecord(limits)) return { state: 'failed' }
  const windows = [windowFrom('primary', limits.primary), windowFrom('secondary', limits.secondary)].filter(
    (w): w is LimitWindow => w !== null
  )
  return { state: 'ok', ...(typeof limits.planType === 'string' ? { plan: limits.planType } : {}), windows }
}

export type CodexTokens =
  | { state: 'ok'; days: { day: string; tokens: number }[]; lifetimeTokens: number | null }
  | { state: 'not-installed' | 'signed-out' | 'failed' }

/** What `account/usage/read` answers: a total per day and one for all time, and no more. */
export function codexTokensFrom(msg: { result?: unknown; error?: unknown }): CodexTokens {
  if (msg.error) return { state: failureOf(msg.error) }
  const result = isRecord(msg.result) ? msg.result : {}
  if (!Array.isArray(result.dailyUsageBuckets)) return { state: 'failed' }
  const days: { day: string; tokens: number }[] = []
  for (const b of result.dailyUsageBuckets as unknown[]) {
    if (isRecord(b) && typeof b.startDate === 'string' && typeof b.tokens === 'number') days.push({ day: b.startDate, tokens: b.tokens })
  }
  const lifetime = isRecord(result.summary) ? result.summary.lifetimeTokens : null
  return { state: 'ok', days, lifetimeTokens: typeof lifetime === 'number' ? lifetime : null }
}

/** Every account together. A lifetime total one of them did not give is not made up. */
export function sumCodexTokens(accounts: CodexTokens[]): {
  state: CodexTokens['state']
  days: { day: string; tokens: number }[]
  lifetimeTokens: number | null
  unread: number
} {
  const read = accounts.filter((a): a is Extract<CodexTokens, { state: 'ok' }> => a.state === 'ok')
  const unread = accounts.length - read.length
  if (read.length === 0) return { state: accounts[0]?.state ?? 'failed', days: [], lifetimeTokens: null, unread }
  const byDay = new Map<string, number>()
  for (const a of read) for (const d of a.days) byDay.set(d.day, (byDay.get(d.day) ?? 0) + d.tokens)
  return {
    state: 'ok',
    days: [...byDay].map(([day, tokens]) => ({ day, tokens })),
    lifetimeTokens: read.reduce<number | null>((sum, a) => (sum === null || a.lifetimeTokens === null ? null : sum + a.lifetimeTokens), 0),
    unread
  }
}

/** The one number the sidebar and Home show: the primary window. */
export function codexBadge(r: { state: string; plan?: string; windows?: LimitWindow[] }): CodexAccountUsage | null {
  const w = r.state === 'ok' ? r.windows?.find((x) => x.id === 'primary') : undefined
  if (!w) return null
  return {
    utilization: w.utilization,
    ...(w.resetsAt ? { resetsAt: w.resetsAt } : {}),
    ...(w.minutes ? { windowMinutes: w.minutes } : {}),
    ...(r.plan ? { planType: r.plan } : {})
  }
}

/** A reading that failed keeps the same account's earlier windows, with their own time. */
export function keepLastGood(previous: ToolLimits | undefined, next: ToolLimits): ToolLimits {
  if (next.state !== 'failed' || !previous || previous.accountId !== next.accountId) return next
  if (previous.windows.length === 0) return next
  return { ...next, ...(previous.plan ? { plan: previous.plan } : {}), readAt: previous.readAt, windows: previous.windows }
}

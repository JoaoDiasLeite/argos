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

export function codexReadingFrom(msg: { result?: unknown; error?: unknown }): CodexReading {
  if (msg.error) {
    // As codex answers it with no login: "codex account authentication required to read
    // rate limits".
    const text = isRecord(msg.error) && typeof msg.error.message === 'string' ? msg.error.message : ''
    return { state: /authentication required/i.test(text) ? 'signed-out' : 'failed' }
  }
  const limits = isRecord(msg.result) ? msg.result.rateLimits : undefined
  if (!isRecord(limits)) return { state: 'failed' }
  const windows = [windowFrom('primary', limits.primary), windowFrom('secondary', limits.secondary)].filter(
    (w): w is LimitWindow => w !== null
  )
  return { state: 'ok', ...(typeof limits.planType === 'string' ? { plan: limits.planType } : {}), windows }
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

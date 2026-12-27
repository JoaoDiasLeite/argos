import type { ProviderId, ToolUsageEntry, ToolUsageReport, UsageEntry } from '../types'
import { dearest, sumToolUsage } from './tool-usage-pure'

export type ToolEntry = ToolUsageEntry & { tool: ProviderId }

export interface AllTools {
  entries: ToolEntry[]
  /** The tools `entries` covers, used or not. */
  read: ProviderId[]
  /** Those whose history could not be read: a total has to say it leaves them out. */
  missing: ProviderId[]
  /** Conversations that could not be read, of the tools that have some. */
  unread: { tool: ProviderId; n: number }[]
}

/** The histories of `tools` as one. One that was not read is absent or null. */
export function allTools(
  tools: ProviderId[],
  reports: { claude?: UsageEntry[] | null; codex?: ToolUsageReport | null; gemini?: ToolUsageReport | null }
): AllTools {
  const out: AllTools = { entries: [], read: [], missing: [], unread: [] }
  for (const tool of tools) {
    let entries: ToolUsageEntry[] | null = null
    let unread = 0
    if (tool === 'claude') entries = reports.claude?.filter((e) => e.day !== 'unknown') ?? null
    else {
      const report = reports[tool]
      if (report && !(report.provider === 'gemini' && report.state === 'failed')) {
        entries = report.entries
        // Codex's `unread` counts accounts, which these entries do not come from.
        unread = report.provider === 'codex' ? report.unreadSessions : report.unread
      }
    }
    if (!entries) {
      out.missing.push(tool)
      continue
    }
    out.read.push(tool)
    for (const e of entries) out.entries.push({ ...e, tool })
    if (unread > 0) out.unread.push({ tool, n: unread })
  }
  return out
}

/** What each tool used, dearest first. */
export function byTool(entries: ToolEntry[], tools: ProviderId[]): { tool: ProviderId; tokens: number; costUsd: number | null }[] {
  return tools
    .map((tool) => {
      const sum = sumToolUsage(entries.filter((e) => e.tool === tool))
      return { tool, tokens: sum.inTok + sum.outTok, costUsd: sum.cost }
    })
    .sort(dearest)
}

import type { ToolUsageEntry } from '../types'

/** Adds a cost that may be unknown: unknown with nothing known stays unknown, never 0. */
export const plus = (a: number | null, b: number | null): number | null => (a === null ? b : b === null ? a : a + b)

/** Dearest first, those with no known price last. */
export const dearest = (a: { costUsd: number | null }, b: { costUsd: number | null }): number => (b.costUsd ?? -1) - (a.costUsd ?? -1)

export interface ToolUsageSum {
  /** Null when there was use and none of it has a price. */
  cost: number | null
  inTok: number
  outTok: number
  cacheTok: number
  /** Tokens of models with no known price, which `cost` leaves out. */
  unpricedTokens: number
  byModel: { model: string; costUsd: number | null; inputTokens: number; outputTokens: number }[]
  byProject: { project: string | null; costUsd: number | null; tokens: number }[]
}

export function sumToolUsage(entries: ToolUsageEntry[]): ToolUsageSum {
  let cost: number | null = entries.length > 0 ? null : 0
  let inTok = 0
  let outTok = 0
  let cacheTok = 0
  let unpricedTokens = 0
  const models = new Map<string, ToolUsageSum['byModel'][number]>()
  const projects = new Map<string | null, ToolUsageSum['byProject'][number]>()
  for (const e of entries) {
    cost = plus(cost, e.costUsd)
    inTok += e.inputTokens
    outTok += e.outputTokens
    cacheTok += e.cacheTokens
    if (e.costUsd === null) unpricedTokens += e.inputTokens + e.outputTokens + e.cacheTokens
    const m = models.get(e.model) ?? { model: e.model, costUsd: null, inputTokens: 0, outputTokens: 0 }
    m.costUsd = plus(m.costUsd, e.costUsd)
    m.inputTokens += e.inputTokens
    m.outputTokens += e.outputTokens
    models.set(e.model, m)
    const p = projects.get(e.project) ?? { project: e.project, costUsd: null, tokens: 0 }
    p.costUsd = plus(p.costUsd, e.costUsd)
    p.tokens += e.inputTokens + e.outputTokens
    projects.set(e.project, p)
  }
  return {
    cost,
    inTok,
    outTok,
    cacheTok,
    unpricedTokens,
    byModel: [...models.values()].sort(dearest),
    byProject: [...projects.values()].sort(dearest)
  }
}

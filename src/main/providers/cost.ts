import { getCatalog } from '../config'
import { priceTokens, priceUsage } from '../list-prices-pure'
import type { RawUsage } from './cost-pure'

export { splitCacheWrite } from './cost-pure'
export type { RawUsage } from './cost-pure'

/**
 * Codex and Gemini report only token counts for a run, not a cost the way the Claude Agent
 * SDK does (`total_cost_usd`). The counts are of a whole turn, so of several requests. A
 * model with no known price adds 0: a run always reports a number, and the views show none
 * for it.
 */
export function costOfRun(modelId: string, usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number }): number {
  const { inputTokens, outputTokens, cacheReadTokens: cacheTokens } = usage
  return priceTokens({ model: modelId, inputTokens, outputTokens, cacheTokens }, getCatalog(), { summed: true }) ?? 0
}

/** What one message of a Claude transcript would cost; null when its model has no known price. */
export function costFromUsage(modelId: string, usage: RawUsage): number | null {
  return priceUsage(modelId, usage, getCatalog())
}

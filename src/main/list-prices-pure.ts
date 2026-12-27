import { CACHE_READ, CACHE_WRITE_5M } from './providers/cost-pure'

/** USD per 1M tokens. */
export interface ListPrice {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

const price = (input: number, output: number, cacheRead: number, cacheWrite = input): ListPrice => ({ input, output, cacheRead, cacheWrite })

// From Google's and OpenAI's own pricing pages (2026-12-27). Kept out of the model
// catalogue, which feeds the pickers: these are models past sessions ran, some of them
// retired, or names only `agy` uses. OpenAI charges cache writes from GPT-5.6 on.
const PRICES: Record<string, ListPrice> = {
  'gemini-4-carbon': price(4, 20, 0.2),
  'gemini-4-neon': price(3, 15, 0.15),
  'gemini-4-hydrogen': price(1.5, 7.5, 0.075),
  'gpt-5': price(1.25, 10, 0.125),
  'gpt-5-codex': price(1.25, 10, 0.125),
  'gpt-5.1': price(1.25, 10, 0.125),
  'gpt-5.1-codex': price(1.25, 10, 0.125),
  'gpt-5.1-codex-max': price(1.25, 10, 0.125),
  'gpt-5.1-codex-mini': price(0.25, 2, 0.025),
  'gpt-5.2': price(1.75, 14, 0.175),
  'gpt-5.2-codex': price(1.75, 14, 0.175),
  'gpt-5.3-codex': price(1.75, 14, 0.175),
  'gpt-5.4': price(2.5, 15, 0.25),
  'gpt-5.4-mini': price(0.75, 4.5, 0.075),
  'gpt-5.5': price(5, 30, 0.5)
}

export interface CatalogPrice {
  id: string
  inputPrice: number
  outputPrice: number
  discovered?: boolean
}

/**
 * The price of the exact model, whatever its effort, or null. Never the nearest name: a
 * "lite" or a trial of a known model has a price of its own. The catalogue comes first, so
 * a price the user wrote in models.json wins.
 */
export function listPrice(model: string, catalog: CatalogPrice[]): ListPrice | null {
  const base = model.replace(/(-tiered)?-(minimal|low|medium|high)$/, '')
  const known = catalog.find((m) => (m.id === model || m.id === base) && !m.discovered && m.inputPrice > 0)
  if (known) return price(known.inputPrice, known.outputPrice, known.inputPrice * CACHE_READ, known.inputPrice * CACHE_WRITE_5M)
  return Object.hasOwn(PRICES, base) ? PRICES[base] : null
}

/** What was used would cost this at list price; null when its model has no known price. */
export function priceTokens(
  r: { model: string; inputTokens: number; outputTokens: number; cacheTokens: number; writeTokens?: number },
  catalog: CatalogPrice[]
): number | null {
  const p = listPrice(r.model, catalog)
  if (!p) return null
  return (r.inputTokens * p.input + r.outputTokens * p.output + r.cacheTokens * p.cacheRead + (r.writeTokens ?? 0) * p.cacheWrite) / 1e6
}

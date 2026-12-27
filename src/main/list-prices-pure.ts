import bundled from '../../prices/models.json'
import { CACHE_READ, CACHE_WRITE_1H, CACHE_WRITE_5M, splitCacheWrite, type RawUsage } from './providers/cost-pure'

/** USD per 1M tokens. */
interface Rates {
  input: number
  output: number
  /** Absent where the model has no such charge of its own: it is input like any other. */
  cacheRead?: number
  cacheWrite?: number
}

export interface ListPrice extends Rates {
  /** What a request pays when its prompt, cache included, is longer than `over` tokens. */
  long?: Rates & { over: number }
}

/** One model of prices/models.json: past ones stay, since old sessions still need a price. */
export interface ListedModel extends ListPrice {
  provider: string
  name: string
  context?: number
  released?: string
  /** In the picker without waiting for a CLI to report it. */
  offer?: boolean
}

export interface PriceList {
  /** YYYY-MM-DD. */
  updated: string
  models: Record<string, ListedModel>
}

const BUNDLED: PriceList = bundled
let LIST = BUNDLED

/** Prices from a newer list than the bundled one (price-list.ts), whose models it lays over. */
export function setPriceList(list: PriceList): void {
  LIST = { updated: list.updated, models: { ...BUNDLED.models, ...list.models } }
}

/** The date of the prices in use: what was priced under another one is worked out again. */
export const priceListDate = (): string => LIST.updated

export const offeredModels = (): [string, ListedModel][] => Object.entries(LIST.models).filter(([, m]) => m.offer)

export function listedModel(id: string): ListedModel | null {
  return Object.hasOwn(LIST.models, id) ? LIST.models[id] : null
}

export interface CatalogPrice {
  id: string
  inputPrice: number
  outputPrice: number
  /** From the user's models.json. */
  own?: boolean
}

/**
 * The price of the exact model, whatever its effort, date or context window, or null. Never
 * the nearest name: a "lite" or a point release of a known model has a price of its own. A
 * price the user wrote in models.json wins.
 */
export function listPrice(model: string, catalog: CatalogPrice[]): ListPrice | null {
  const base = model.replace(/\[1m\]$/, '').replace(/-20\d{6}$/, '').replace(/(-tiered)?-(minimal|low|medium|high)$/, '')
  const listed = listedModel(model) ?? listedModel(base)
  const mine = catalog.find((m) => m.own && (m.id === model || m.id === base) && m.inputPrice > 0)
  if (!mine) return listed
  const rate = (own: number | undefined, usual: number): number => mine.inputPrice * (listed && own !== undefined ? own / listed.input : usual)
  return {
    input: mine.inputPrice,
    output: mine.outputPrice,
    cacheRead: rate(listed?.cacheRead, CACHE_READ),
    cacheWrite: rate(listed?.cacheWrite, CACHE_WRITE_5M)
  }
}

export interface PricedTokens {
  model: string
  /** Not counting what was read from the cache or written to it. */
  inputTokens: number
  outputTokens: number
  /** Read from the cache. */
  cacheTokens: number
  writeTokens?: number
  /** Written to last an hour, which only Claude charges apart. */
  write1hTokens?: number
}

/**
 * What one request would cost at list price; null when its model has no known price.
 * `summed`: the counts are of several requests, so their length says nothing of any of them.
 */
export function priceTokens(r: PricedTokens, catalog: CatalogPrice[], { summed = false } = {}): number | null {
  const write = r.writeTokens ?? 0
  const write1h = r.write1hTokens ?? 0
  const prompt = r.inputTokens + r.cacheTokens + write + write1h
  if (prompt + r.outputTokens === 0) return 0
  const listed = listPrice(r.model, catalog)
  if (!listed) return null
  const p: Rates = !summed && listed.long && prompt > listed.long.over ? listed.long : listed
  return (
    (r.inputTokens * p.input +
      r.outputTokens * p.output +
      r.cacheTokens * (p.cacheRead ?? p.input) +
      write * (p.cacheWrite ?? p.input) +
      write1h * p.input * CACHE_WRITE_1H) /
    1e6
  )
}

/** Fast mode costs twice as much, cache included, on every Claude model that has it. */
const FAST = 2

/** `priceTokens` of the `usage` block of one of Claude's messages. */
export function priceUsage(model: string, usage: RawUsage, catalog: CatalogPrice[]): number | null {
  const { write5m, write1h } = splitCacheWrite(usage)
  const cost = priceTokens(
    {
      model,
      inputTokens: usage.input_tokens ?? 0,
      outputTokens: usage.output_tokens ?? 0,
      cacheTokens: usage.cache_read_input_tokens ?? 0,
      writeTokens: write5m,
      write1hTokens: write1h
    },
    catalog
  )
  return cost !== null && usage.speed === 'fast' ? cost * FAST : cost
}

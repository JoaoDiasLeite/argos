import type { ListedModel, PriceList } from './list-prices-pure'

// What of a downloaded price list is let in. Pure; the download is price-list.ts.

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isPrice = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1000
const isOptional = (v: unknown): boolean => v === undefined || isPrice(v)
const hasRates = (v: Record<string, unknown>): boolean =>
  isPrice(v.input) && v.input !== 0 && isPrice(v.output) && v.output !== 0 && isOptional(v.cacheRead) && isOptional(v.cacheWrite)

function isModel(v: unknown): v is ListedModel {
  if (!isRecord(v) || !hasRates(v)) return false
  if (v.provider !== 'claude' && v.provider !== 'codex' && v.provider !== 'gemini') return false
  if (typeof v.name !== 'string' || v.name.length > 60) return false
  if (v.context !== undefined && typeof v.context !== 'number') return false
  return v.long === undefined || (isRecord(v.long) && typeof v.long.over === 'number' && v.long.over > 0 && hasRates(v.long))
}

/** The list with only its well-formed models; null when nothing in it can be used. */
export function cleanPriceList(raw: unknown): PriceList | null {
  if (!isRecord(raw) || typeof raw.updated !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw.updated) || !isRecord(raw.models)) return null
  const models = Object.entries(raw.models).filter((e): e is [string, ListedModel] => isModel(e[1]))
  return models.length > 0 ? { updated: raw.updated, models: Object.fromEntries(models) } : null
}

export const isNewer = (updated: string, than: string): boolean => updated > than

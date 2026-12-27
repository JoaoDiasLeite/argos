import type { EurRate } from '../shared/currency'

export function isEurRate(v: unknown): v is EurRate {
  if (typeof v !== 'object' || v === null) return false
  const { usdPerEur, date } = v as Record<string, unknown>
  // Far from anything the euro has ever been worth: a mistake, not a rate.
  return typeof usdPerEur === 'number' && usdPerEur > 0.5 && usdPerEur < 3 && typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)
}

/** The dollar in the European Central Bank's daily file; null when it is not there. */
export function parseEcbRates(xml: string): EurRate | null {
  const date = /\btime=['"]([^'"]*)['"]/.exec(xml)?.[1]
  const usd = /\bcurrency=['"]USD['"]\s+rate=['"]([^'"]*)['"]/.exec(xml)?.[1]
  const rate = { usdPerEur: Number(usd), date }
  return isEurRate(rate) ? rate : null
}

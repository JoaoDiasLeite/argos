/** The currencies costs can be shown in. They are worked out, and kept, in dollars. */
export const CURRENCIES = ['usd', 'eur'] as const
export type Currency = (typeof CURRENCIES)[number]
export const isCurrency = (v: unknown): v is Currency => (CURRENCIES as readonly unknown[]).includes(v)

/** The European Central Bank's reference rate. */
export interface EurRate {
  /** Dollars one euro buys. */
  usdPerEur: number
  /** The day it is from, YYYY-MM-DD: the bank publishes none on weekends and holidays. */
  date: string
}

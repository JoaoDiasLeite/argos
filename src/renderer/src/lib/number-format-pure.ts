import type { Currency, EurRate } from '../../../shared/currency'

// Numbers, money and sizes in the language the app is showing.
//
// `locale` is what `useLanguage()` returns: 'pt-PT', or undefined for English. English does
// not fall through to the operating system's own format here (as dates still do): a Portuguese
// Windows with the app in English would otherwise print "0,42 US$" in an English sentence.
const FALLBACK = 'en-US'

const cache = new Map<string, Intl.NumberFormat>()
function nf(locale: string | undefined, options: Intl.NumberFormatOptions): Intl.NumberFormat {
  const loc = locale ?? FALLBACK
  const key = `${loc}|${JSON.stringify(options)}`
  let f = cache.get(key)
  if (!f) {
    f = new Intl.NumberFormat(loc, options)
    cache.set(key, f)
  }
  return f
}

/** `digits` places after the separator, always: 3.2 -> "3.20" or "3,20". */
export function formatFixed(n: number, locale: string | undefined, digits: number): string {
  return nf(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n)
}

export interface Money {
  /** An amount in dollars, in the currency shown. */
  format: (usd: number, digits?: number) => string
  /** For a chart's y labels: whole from ten up. */
  axis: (usd: number) => string
  /** A list price, with only the decimals it has. */
  price: (usd: number) => string
  /** What `format` writes: dollars while euros are wanted and there is no rate. */
  shown: Currency
  rate: EurRate | null
}

/** Money in the currency the user chose. Every amount in the app is in dollars. */
export function moneyIn(wanted: Currency, rate: EurRate | null, locale: string | undefined): Money {
  const shown: Currency = wanted === 'eur' && rate ? 'eur' : 'usd'
  const convert = (usd: number): number => (shown === 'eur' && rate ? usd / rate.usdPerEur : usd)
  const write = (usd: number, min: number, max: number): string =>
    nf(locale, { style: 'currency', currency: shown === 'eur' ? 'EUR' : 'USD', minimumFractionDigits: min, maximumFractionDigits: max }).format(convert(usd))
  return {
    format: (usd, digits = 2) => write(usd, digits, digits),
    axis: (usd) => (convert(usd) >= 10 || usd === 0 ? write(usd, 0, 0) : write(usd, 2, 2)),
    price: (usd) => write(usd, 0, 3),
    shown,
    rate
  }
}

/** Token counts: "2.1 M", "412 k", "8.4 k", "310". */
export function formatCompact(n: number, locale: string | undefined): string {
  if (n >= 1e9) return `${formatFixed(n / 1e9, locale, 1)} B`
  if (n >= 1e6) return `${formatFixed(n / 1e6, locale, 1)} M`
  if (n >= 1e4) return `${formatFixed(Math.round(n / 1e3), locale, 0)} k`
  if (n >= 1e3) return `${formatFixed(n / 1e3, locale, 1)} k`
  return formatFixed(Math.round(n), locale, 0)
}

const UNITS = ['KB', 'MB', 'GB', 'TB'] as const

/** File sizes: "512 B", "1.5 KB", "12 MB". One decimal below 10, none above. */
export function formatBytes(n: number, locale: string | undefined): string {
  if (n < 1024) return `${formatFixed(n, locale, 0)} B`
  let v = n / 1024
  let i = 0
  while (v >= 1024 && i < UNITS.length - 1) {
    v /= 1024
    i += 1
  }
  return `${formatFixed(v, locale, v < 10 ? 1 : 0)} ${UNITS[i]}`
}

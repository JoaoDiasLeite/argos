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

/** US dollars: "$0.42", "0,42 US$". */
export function formatUsd(n: number, locale: string | undefined, digits = 2): string {
  return nf(locale, { style: 'currency', currency: 'USD', minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n)
}

/** A rounded whole dollar amount for a chart axis: "$9", "9 US$". */
export function formatUsdWhole(n: number, locale: string | undefined): string {
  return formatUsd(n, locale, 0)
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

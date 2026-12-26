import type { MessageKey } from '../../../shared/i18n'
import { formatUsd, formatUsdWhole } from './number-format-pure'

/** The ranges of the Usage history; `caption` names a cost over one, `tokens` a count. */
export type RangeKey = '2d' | 'week' | 'month' | 'year' | 'all'
export const RANGES: { key: RangeKey; label: MessageKey; days: number | null; caption: MessageKey; tokens: MessageKey }[] = [
  { key: '2d', label: 'usage.range.2d.label', days: 2, caption: 'usage.range.2d.caption', tokens: 'usage.range.2d.tokens' },
  { key: 'week', label: 'usage.range.week.label', days: 7, caption: 'usage.range.week.caption', tokens: 'usage.range.week.tokens' },
  { key: 'month', label: 'usage.range.month.label', days: 30, caption: 'usage.range.month.caption', tokens: 'usage.range.month.tokens' },
  { key: 'year', label: 'usage.range.year.label', days: 365, caption: 'usage.range.year.caption', tokens: 'usage.range.year.tokens' },
  { key: 'all', label: 'usage.range.all.label', days: null, caption: 'usage.range.all.caption', tokens: 'usage.range.all.tokens' }
]

export const rangeOf = (key: RangeKey): (typeof RANGES)[number] => RANGES.find((r) => r.key === key)!
/** Null for all time. */
export const daysOf = (key: RangeKey): number | null => rangeOf(key).days

/** "$9" / "$0.42" for the chart's y labels. */
export const usdAxis = (n: number, locale: string | undefined): string =>
  n >= 10 || n === 0 ? formatUsdWhole(n, locale) : formatUsd(n, locale)
